-- ============================================
-- Complete schema for a NEW, empty Supabase project: run this file once in the
-- SQL Editor and nothing else. An existing project gets the files in
-- migrations/ instead. Keep both in step: src/test/schema.test.ts runs this.
-- ============================================

CREATE TABLE public.categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    icon TEXT DEFAULT '📦',
    color TEXT DEFAULT '#7C3AED',
    is_default BOOLEAN DEFAULT false,
    type TEXT DEFAULT 'expense' CHECK (type IN ('income', 'expense', 'savings')),
    created_at TIMESTAMP DEFAULT NOW(),
    CONSTRAINT categories_id_user_id_key UNIQUE (id, user_id)
);

CREATE INDEX idx_categories_user_id ON public.categories(user_id);
CREATE UNIQUE INDEX idx_categories_user_id_name_unique ON public.categories(user_id, name);

ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can only see their own categories"
    ON public.categories
    FOR ALL
    USING (auth.uid() = user_id);

-- ---- Recurring transactions ("gastos fijos"): monthly templates ----

CREATE TABLE IF NOT EXISTS public.recurring_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    description TEXT NOT NULL CHECK (char_length(description) BETWEEN 1 AND 200),
    -- Positive, in cents of `currency`. USD templates are converted at the rate of the day they're confirmed.
    amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
    currency TEXT NOT NULL DEFAULT 'ARS' CHECK (currency IN ('ARS', 'USD')),
    transaction_type TEXT NOT NULL DEFAULT 'expense' CHECK (transaction_type IN ('expense', 'income', 'savings')),
    category_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
    payment_method TEXT NOT NULL DEFAULT 'debit' CHECK (payment_method IN ('debit', 'credit')),
    is_salary BOOLEAN NOT NULL DEFAULT false,
    -- Clamped to the month's last day for short months (e.g. 31 -> 30 Nov)
    day_of_month INTEGER NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
    -- First month ('YYYY-MM') it applies to
    start_period TEXT NOT NULL CHECK (start_period ~ '^\d{4}-\d{2}$'),
    -- Months the user chose to skip
    skipped_periods TEXT[] NOT NULL DEFAULT '{}',
    active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_recurring_transactions_user_id ON public.recurring_transactions(user_id);

ALTER TABLE public.recurring_transactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users manage their own recurring transactions" ON public.recurring_transactions;
CREATE POLICY "Users manage their own recurring transactions"
    ON public.recurring_transactions
    FOR ALL
    TO authenticated
    USING ((SELECT auth.uid()) = user_id)
    WITH CHECK ((SELECT auth.uid()) = user_id);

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

CREATE TABLE public.expenses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    description TEXT NOT NULL,
    -- Positive for expenses and savings, negative for income. A transfer is positive
    -- when the money leaves the account and negative when it arrives.
    amount_cents BIGINT NOT NULL,
    currency TEXT DEFAULT 'ARS',
    exchange_rate DECIMAL(10,2) DEFAULT 1000,
    usd_amount_cents BIGINT,
    -- Set when it was paid in USD: the amount as entered
    original_currency TEXT CHECK (original_currency IN ('ARS', 'USD')),
    original_amount_cents BIGINT,
    -- RESTRICT: a category in use can't be deleted
    category_id UUID CONSTRAINT fk_expenses_category REFERENCES public.categories(id) ON DELETE RESTRICT,
    payment_method TEXT CHECK (payment_method IN ('debit', 'credit')),
    transaction_type TEXT DEFAULT 'expense' CHECK (transaction_type IN ('expense', 'income', 'savings', 'transfer')),
    is_salary BOOLEAN DEFAULT false,
    is_installment BOOLEAN DEFAULT false,
    installment_group_id UUID,
    installment_number INTEGER,
    total_installments INTEGER,
    installment_amount_cents BIGINT,
    date DATE NOT NULL,
    status TEXT DEFAULT 'paid' CHECK (status IN ('paid', 'pending')),
    -- Set when the row is a confirmed month ('YYYY-MM') of a recurring transaction
    recurring_id UUID REFERENCES public.recurring_transactions(id) ON DELETE SET NULL,
    recurring_period TEXT CHECK (recurring_period IS NULL OR recurring_period ~ '^\d{4}-\d{2}$'),
    -- Null for everything entered before accounts existed, or by hand without one
    account_id UUID,
    -- Set when it came from a statement file
    import_id UUID,
    -- Entered by hand and later found in a statement, so undoing that import keeps it
    matched BOOLEAN NOT NULL DEFAULT false,
    -- What the statement said, kept when the description is edited
    statement_text TEXT,
    -- Identifies the movement within its account, so importing it again is skipped
    external_key TEXT,
    -- Shared by both sides of a transfer between own accounts
    transfer_group_id UUID,
    -- On income: the expense this money pays back. Not a foreign key, so deleting that expense
    -- and undoing it keeps the link. While the expense is missing, this is ordinary income.
    refund_of UUID,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW(),
    CONSTRAINT check_amount_cents_sign CHECK (
        (transaction_type = 'expense' AND amount_cents >= 0) OR
        (transaction_type = 'savings' AND amount_cents >= 0) OR
        (transaction_type = 'income' AND amount_cents <= 0) OR
        transaction_type = 'transfer'
    ),
    CONSTRAINT expenses_account_fkey FOREIGN KEY (account_id, user_id) REFERENCES public.accounts(id, user_id),
    CONSTRAINT expenses_import_fkey FOREIGN KEY (import_id, user_id) REFERENCES public.imports(id, user_id) ON DELETE SET NULL (import_id),
    CONSTRAINT expenses_account_external_key UNIQUE (account_id, external_key),
    CONSTRAINT check_external_key_account CHECK (external_key IS NULL OR account_id IS NOT NULL),
    CONSTRAINT check_transfer_group CHECK (transfer_group_id IS NULL OR transaction_type = 'transfer'),
    CONSTRAINT check_refund_income CHECK (refund_of IS NULL OR transaction_type = 'income'),
    CONSTRAINT check_installments_range CHECK (
        is_installment = false OR
        (is_installment = true AND total_installments BETWEEN 1 AND 24)
    )
);

CREATE INDEX idx_expenses_user_id ON public.expenses(user_id);
CREATE INDEX idx_expenses_category ON public.expenses(category_id);
CREATE INDEX idx_expenses_installment ON public.expenses(installment_group_id);
CREATE INDEX idx_expenses_date ON public.expenses(date);
CREATE INDEX idx_expenses_transaction_type ON public.expenses(transaction_type);
CREATE INDEX idx_expenses_is_salary ON public.expenses(is_salary) WHERE transaction_type = 'income';
CREATE INDEX idx_expenses_import ON public.expenses(import_id) WHERE import_id IS NOT NULL;
CREATE INDEX idx_expenses_transfer_group ON public.expenses(transfer_group_id) WHERE transfer_group_id IS NOT NULL;
-- A recurring month can't be confirmed twice, even from two devices at once
CREATE UNIQUE INDEX idx_expenses_recurring_period_unique
    ON public.expenses(recurring_id, recurring_period)
    WHERE recurring_id IS NOT NULL;

ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can only see their own expenses"
    ON public.expenses
    FOR ALL
    USING (auth.uid() = user_id);

CREATE FUNCTION update_updated_at_column()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

CREATE TRIGGER update_expenses_updated_at
    BEFORE UPDATE ON public.expenses
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

-- Creates every installment of a card purchase in one transaction
CREATE FUNCTION create_installments(
    p_user_id UUID,
    p_description TEXT,
    p_amount_cents BIGINT,
    p_currency TEXT,
    p_exchange_rate NUMERIC,
    p_usd_amount_cents BIGINT,
    p_category_id UUID,
    p_installment_count INTEGER,
    p_base_date DATE,
    p_billing_day INTEGER
)
RETURNS UUID[]
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v_installment_group_id UUID := gen_random_uuid();
    v_installment_amount BIGINT;
    v_remainder BIGINT;
    v_current_amount BIGINT;
    v_installment_date DATE;
    v_installment_ids UUID[] := '{}';
    v_new_id UUID;
    v_base_month_index INTEGER; -- 0-based month of the base date, for safe arithmetic
    v_target_year INTEGER;
    v_target_month INTEGER;
    v_i INTEGER;
BEGIN
    -- Calculate base installment amount
    v_installment_amount := p_amount_cents / p_installment_count;
    v_remainder := p_amount_cents % p_installment_count;

    -- 0-based month index of the base date (e.g. January = 0)
    v_base_month_index := EXTRACT(MONTH FROM p_base_date)::INTEGER - 1;

    -- Create all installments in a single transaction
    FOR v_i IN 0..p_installment_count-1 LOOP
        -- First installment gets the remainder
        IF v_i = 0 THEN
            v_current_amount := v_installment_amount + v_remainder;
        ELSE
            v_current_amount := v_installment_amount;
        END IF;

        -- Compute target year/month with integer arithmetic so MAKE_DATE
        -- always gets a valid month (1-12)
        v_target_year := EXTRACT(YEAR FROM p_base_date)::INTEGER + (v_base_month_index + v_i) / 12;
        v_target_month := (v_base_month_index + v_i) % 12 + 1;

        v_installment_date := MAKE_DATE(
            v_target_year,
            v_target_month,
            LEAST(p_billing_day, 28)
        );

        INSERT INTO expenses (
            user_id,
            description,
            amount_cents,
            currency,
            exchange_rate,
            usd_amount_cents,
            category_id,
            payment_method,
            is_installment,
            installment_group_id,
            installment_number,
            total_installments,
            installment_amount_cents,
            date,
            status,
            transaction_type
        ) VALUES (
            p_user_id,
            p_description || ' (' || (v_i + 1) || '/' || p_installment_count || ')',
            v_current_amount,
            p_currency,
            p_exchange_rate,
            FLOOR(v_current_amount / p_exchange_rate),
            p_category_id,
            'credit',
            true,
            v_installment_group_id,
            v_i + 1,
            p_installment_count,
            v_current_amount,
            v_installment_date,
            'pending',
            'expense'
        )
        RETURNING id INTO v_new_id;

        v_installment_ids := array_append(v_installment_ids, v_new_id);
    END LOOP;

    RETURN v_installment_ids;
END;
$$;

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

    -- A fixed bill found in the statement is that month confirmed, so it isn't asked for again.
    -- Skipped when it was confirmed meanwhile. Undoing the import deletes the row and with it
    -- the link; a row entered by hand keeps it, because it still is that bill.
    UPDATE expenses e
    SET recurring_id = t.id, recurring_period = b.period
    FROM jsonb_to_recordset(p->'bills') AS b(external_key TEXT, recurring_id UUID, period TEXT)
    JOIN recurring_transactions t ON t.id = b.recurring_id AND t.user_id = v_user
    WHERE e.account_id = v_account AND e.external_key = b.external_key AND e.user_id = v_user
      AND e.recurring_id IS NULL AND e.transaction_type = t.transaction_type
      AND NOT EXISTS (SELECT 1 FROM expenses c WHERE c.recurring_id = t.id AND c.recurring_period = b.period);

    -- Partial refunds, tied to the payment from this statement or an earlier one
    UPDATE expenses e
    SET refund_of = paid.id
    FROM jsonb_to_recordset(p->'refunds') AS r(external_key TEXT, payment_key TEXT)
    JOIN expenses paid ON paid.account_id = v_account AND paid.external_key = r.payment_key
                      AND paid.user_id = v_user AND paid.transaction_type = 'expense'
    WHERE e.account_id = v_account AND e.external_key = r.external_key AND e.user_id = v_user
      AND e.transaction_type = 'income';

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

-- ---- Settings that follow the user across devices ----

CREATE TABLE IF NOT EXISTS public.user_settings (
    user_id UUID PRIMARY KEY DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    -- category_id -> monthly budget in ARS cents
    budgets JSONB NOT NULL DEFAULT '{}'::jsonb,
    monthly_savings_goal_usd NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (monthly_savings_goal_usd >= 0),
    billing_day INTEGER NOT NULL DEFAULT 10 CHECK (billing_day BETWEEN 1 AND 28),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users manage their own settings" ON public.user_settings;
CREATE POLICY "Users manage their own settings"
    ON public.user_settings
    FOR ALL
    TO authenticated
    USING ((SELECT auth.uid()) = user_id)
    WITH CHECK ((SELECT auth.uid()) = user_id);

-- ---- Keep-alive, written once a day by api/keepalive.ts ----

CREATE TABLE IF NOT EXISTS public.keepalive (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    last_ping TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.keepalive ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.keepalive FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.touch_keepalive()
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
    INSERT INTO public.keepalive (id, last_ping) VALUES (1, NOW())
    ON CONFLICT (id) DO UPDATE SET last_ping = EXCLUDED.last_ping;
$$;

REVOKE ALL ON FUNCTION public.touch_keepalive() FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION public.touch_keepalive() TO anon;
