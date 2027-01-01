-- ============================================
-- Groundwork for importing statements: accounts, import history, category rules
-- and transfers between own accounts.
--
-- Only adds tables and columns: no existing row is changed, and the version of
-- the app from before this migration keeps working. It runs as one transaction,
-- so if anything fails nothing is applied.
-- ============================================

BEGIN;

ALTER TABLE public.categories ADD CONSTRAINT categories_id_user_id_key UNIQUE (id, user_id);

-- ---- Accounts: where the money is (bank, Mercado Pago, a card, cash) ----

CREATE TABLE public.accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
    kind TEXT NOT NULL CHECK (kind IN ('bank', 'wallet', 'card', 'cash')),
    -- Which file format its statements come in, e.g. 'bna' or 'mercadopago'
    provider TEXT,
    -- Hidden instead of deleted once it has transactions
    archived BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, name),
    -- Target of the (id, user_id) foreign keys, which stop a row from pointing at another user's account
    UNIQUE (id, user_id)
);

-- ---- Imports: one row per statement file ----

CREATE TABLE public.imports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    account_id UUID NOT NULL,
    file_name TEXT NOT NULL,
    period_start DATE NOT NULL,
    period_end DATE NOT NULL,
    -- As stated in the file: one statement's closing should be the next one's opening
    opening_balance_cents BIGINT,
    closing_balance_cents BIGINT,
    -- Movements in the file, and how many were new
    row_count INTEGER NOT NULL CHECK (row_count >= 0),
    imported_count INTEGER NOT NULL CHECK (imported_count BETWEEN 0 AND row_count),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (period_start <= period_end),
    UNIQUE (id, user_id),
    FOREIGN KEY (account_id, user_id) REFERENCES public.accounts(id, user_id)
);

CREATE INDEX idx_imports_account ON public.imports(account_id, period_end);
CREATE INDEX idx_imports_user_id ON public.imports(user_id);

-- ---- Category rules: what to do with a merchant or person next time ----

CREATE TABLE public.category_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    -- Statement text, lowercased and without extra spaces
    pattern TEXT NOT NULL CHECK (char_length(pattern) BETWEEN 1 AND 200 AND pattern = lower(btrim(pattern))),
    match_type TEXT NOT NULL DEFAULT 'exact' CHECK (match_type IN ('exact', 'contains')),
    transaction_type TEXT NOT NULL DEFAULT 'expense' CHECK (transaction_type IN ('expense', 'income', 'savings', 'transfer')),
    category_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- Only expenses have a category, and an expense rule without one says nothing
    CHECK ((transaction_type = 'expense') = (category_id IS NOT NULL)),
    UNIQUE (user_id, match_type, pattern),
    FOREIGN KEY (category_id, user_id) REFERENCES public.categories(id, user_id) ON DELETE CASCADE
);

CREATE INDEX idx_category_rules_category ON public.category_rules(category_id);

-- ---- Access: each user sees and changes only their own rows ----

ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.accounts FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.accounts TO authenticated;
CREATE POLICY "Users manage their own accounts"
    ON public.accounts
    FOR ALL
    TO authenticated
    USING ((SELECT auth.uid()) = user_id)
    WITH CHECK ((SELECT auth.uid()) = user_id);

ALTER TABLE public.imports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.imports FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.imports TO authenticated;
CREATE POLICY "Users manage their own imports"
    ON public.imports
    FOR ALL
    TO authenticated
    USING ((SELECT auth.uid()) = user_id)
    WITH CHECK ((SELECT auth.uid()) = user_id);

ALTER TABLE public.category_rules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.category_rules FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.category_rules TO authenticated;
CREATE POLICY "Users manage their own category rules"
    ON public.category_rules
    FOR ALL
    TO authenticated
    USING ((SELECT auth.uid()) = user_id)
    WITH CHECK ((SELECT auth.uid()) = user_id);

-- ---- Transactions ----

ALTER TABLE public.expenses
    ADD COLUMN account_id UUID,
    ADD COLUMN import_id UUID,
    ADD COLUMN statement_text TEXT,
    ADD COLUMN external_key TEXT,
    ADD COLUMN transfer_group_id UUID;

COMMENT ON COLUMN public.expenses.account_id IS 'Null for everything entered before accounts existed, or by hand without one';
COMMENT ON COLUMN public.expenses.import_id IS 'Set when it came from a statement file';
COMMENT ON COLUMN public.expenses.statement_text IS 'What the statement said, kept when the description is edited';
COMMENT ON COLUMN public.expenses.external_key IS 'Identifies the movement within its account, so importing it again is skipped';
COMMENT ON COLUMN public.expenses.transfer_group_id IS 'Shared by both sides of a transfer between own accounts';

-- Replace the two checks that list the allowed types, whatever they are called
DO $$
DECLARE
    v_name TEXT;
BEGIN
    FOR v_name IN
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'public.expenses'::regclass AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%transaction_type%'
    LOOP
        EXECUTE format('ALTER TABLE public.expenses DROP CONSTRAINT %I', v_name);
    END LOOP;
END $$;

ALTER TABLE public.expenses
    ADD CONSTRAINT expenses_transaction_type_check CHECK (transaction_type IN ('expense', 'income', 'savings', 'transfer')),
    -- A transfer is positive when the money leaves the account and negative when it arrives
    ADD CONSTRAINT check_amount_cents_sign CHECK (
        (transaction_type = 'expense' AND amount_cents >= 0) OR
        (transaction_type = 'savings' AND amount_cents >= 0) OR
        (transaction_type = 'income' AND amount_cents <= 0) OR
        transaction_type = 'transfer'
    ),
    ADD CONSTRAINT expenses_account_fkey FOREIGN KEY (account_id, user_id) REFERENCES public.accounts(id, user_id),
    ADD CONSTRAINT expenses_import_fkey FOREIGN KEY (import_id, user_id) REFERENCES public.imports(id, user_id) ON DELETE SET NULL (import_id),
    ADD CONSTRAINT expenses_account_external_key UNIQUE (account_id, external_key),
    ADD CONSTRAINT check_external_key_account CHECK (external_key IS NULL OR account_id IS NOT NULL),
    ADD CONSTRAINT check_transfer_group CHECK (transfer_group_id IS NULL OR transaction_type = 'transfer');

CREATE INDEX idx_expenses_import ON public.expenses(import_id) WHERE import_id IS NOT NULL;
CREATE INDEX idx_expenses_transfer_group ON public.expenses(transfer_group_id) WHERE transfer_group_id IS NOT NULL;

-- category_id had two foreign keys with opposite rules. Keep the one that stops a
-- category in use from being deleted; the other (SET NULL) never got to act.
DO $$
DECLARE
    v_name TEXT;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.expenses'::regclass AND contype = 'f'
          AND confrelid = 'public.categories'::regclass AND confdeltype = 'r'
    ) THEN
        RAISE EXCEPTION 'expenses has no ON DELETE RESTRICT link to categories; nothing was changed';
    END IF;
    FOR v_name IN
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'public.expenses'::regclass AND contype = 'f'
          AND confrelid = 'public.categories'::regclass AND confdeltype = 'n'
    LOOP
        EXECUTE format('ALTER TABLE public.expenses DROP CONSTRAINT %I', v_name);
    END LOOP;
END $$;

COMMIT;
