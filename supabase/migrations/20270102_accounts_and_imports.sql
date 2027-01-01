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
    -- The statement's whole text for it, lowercased and without extra spaces
    pattern TEXT NOT NULL CHECK (char_length(pattern) BETWEEN 1 AND 200 AND pattern = lower(btrim(pattern))),
    transaction_type TEXT NOT NULL DEFAULT 'expense' CHECK (transaction_type IN ('expense', 'income', 'savings', 'transfer')),
    category_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- Only expenses have a category, and an expense rule without one says nothing
    CHECK ((transaction_type = 'expense') = (category_id IS NOT NULL)),
    UNIQUE (user_id, pattern),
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
    ADD COLUMN matched BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN statement_text TEXT,
    ADD COLUMN external_key TEXT,
    ADD COLUMN transfer_group_id UUID;

COMMENT ON COLUMN public.expenses.account_id IS 'Null for everything entered before accounts existed, or by hand without one';
COMMENT ON COLUMN public.expenses.import_id IS 'Set when it came from a statement file';
COMMENT ON COLUMN public.expenses.matched IS 'Entered by hand and later found in a statement, so undoing that import keeps it';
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

-- Saves a reviewed statement in one transaction: everything or nothing. Runs with the
-- caller's own permissions, so row-level security applies to each statement in it.
CREATE FUNCTION public.save_import(p JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v_user UUID := auth.uid();
    v_account UUID := (p->'account'->>'id')::UUID;
    v_import UUID;
    v_inserted INTEGER;
    v_matched INTEGER;
    v_group UUID;
    v_row RECORD;
BEGIN
    IF v_account IS NULL THEN
        INSERT INTO accounts (user_id, name, kind, provider)
        VALUES (v_user, p->'account'->>'name', p->'account'->>'kind', p->'account'->>'provider')
        RETURNING id INTO v_account;
    END IF;

    INSERT INTO imports (user_id, account_id, file_name, period_start, period_end,
                         opening_balance_cents, closing_balance_cents, row_count, imported_count)
    VALUES (v_user, v_account, p->>'file_name', (p->>'period_start')::DATE, (p->>'period_end')::DATE,
            (p->>'opening_balance_cents')::BIGINT, (p->>'closing_balance_cents')::BIGINT, (p->>'row_count')::INTEGER, 0)
    RETURNING id INTO v_import;

    INSERT INTO expenses (user_id, account_id, import_id, description, amount_cents, currency, exchange_rate, usd_amount_cents,
                          category_id, payment_method, date, status, transaction_type, is_salary, statement_text, external_key)
    SELECT v_user, v_account, v_import, r.description, r.amount_cents, 'ARS', r.exchange_rate, r.usd_amount_cents,
           r.category_id, 'debit', r.date, 'paid', r.transaction_type, r.is_salary, r.statement_text, r.external_key
    FROM jsonb_to_recordset(p->'rows') AS r(
        description TEXT, amount_cents BIGINT, exchange_rate NUMERIC, usd_amount_cents BIGINT, category_id UUID,
        date DATE, transaction_type TEXT, is_salary BOOLEAN, statement_text TEXT, external_key TEXT)
    ON CONFLICT (account_id, external_key) DO NOTHING;
    GET DIAGNOSTICS v_inserted = ROW_COUNT;

    -- Entered by hand before: keep the row as the user wrote it and only tie it to the statement
    UPDATE expenses e
    SET account_id = v_account, import_id = v_import, matched = true,
        statement_text = m.statement_text, external_key = m.external_key
    FROM jsonb_to_recordset(p->'matches') AS m(expense_id UUID, statement_text TEXT, external_key TEXT)
    WHERE e.id = m.expense_id AND e.user_id = v_user AND e.account_id IS NULL;
    GET DIAGNOSTICS v_matched = ROW_COUNT;

    -- Tie each transfer to its other side, when that account was imported first
    FOR v_row IN
        SELECT * FROM jsonb_to_recordset(p->'rows') AS r(external_key TEXT, transfer_with UUID)
        WHERE transfer_with IS NOT NULL
    LOOP
        v_group := gen_random_uuid();
        UPDATE expenses SET transfer_group_id = v_group
        WHERE id = v_row.transfer_with AND user_id = v_user AND transaction_type = 'transfer' AND transfer_group_id IS NULL;
        IF FOUND THEN
            UPDATE expenses SET transfer_group_id = v_group
            WHERE account_id = v_account AND external_key = v_row.external_key AND transaction_type = 'transfer';
        END IF;
    END LOOP;

    INSERT INTO category_rules (user_id, pattern, transaction_type, category_id)
    SELECT v_user, r.pattern, r.transaction_type, r.category_id
    FROM jsonb_to_recordset(p->'rules') AS r(pattern TEXT, transaction_type TEXT, category_id UUID)
    ON CONFLICT (user_id, pattern)
    DO UPDATE SET transaction_type = EXCLUDED.transaction_type, category_id = EXCLUDED.category_id;

    UPDATE imports SET imported_count = v_inserted + v_matched WHERE id = v_import;
    RETURN jsonb_build_object('import_id', v_import, 'inserted', v_inserted, 'matched', v_matched);
END;
$$;

-- Removes what an import added. Rows the user had entered by hand stay, as they were.
CREATE FUNCTION public.undo_import(p_import_id UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v_groups UUID[];
    v_deleted INTEGER;
BEGIN
    UPDATE expenses
    SET account_id = NULL, import_id = NULL, matched = false, statement_text = NULL, external_key = NULL
    WHERE import_id = p_import_id AND matched AND user_id = auth.uid();

    SELECT array_agg(transfer_group_id) INTO v_groups
    FROM expenses WHERE import_id = p_import_id AND transfer_group_id IS NOT NULL AND user_id = auth.uid();
    DELETE FROM expenses WHERE import_id = p_import_id AND user_id = auth.uid();
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    UPDATE expenses SET transfer_group_id = NULL WHERE transfer_group_id = ANY (v_groups) AND user_id = auth.uid();

    DELETE FROM imports WHERE id = p_import_id AND user_id = auth.uid();
    RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.save_import(JSONB), public.undo_import(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_import(JSONB), public.undo_import(UUID) TO authenticated;

COMMIT;
