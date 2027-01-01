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
    created_at TIMESTAMP DEFAULT NOW()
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

-- ---- Transactions ----

CREATE TABLE public.expenses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    description TEXT NOT NULL,
    -- Positive for expenses and savings, negative for income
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
    transaction_type TEXT DEFAULT 'expense' CHECK (transaction_type IN ('expense', 'income', 'savings')),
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
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW(),
    CONSTRAINT check_amount_cents_sign CHECK (
        (transaction_type = 'expense' AND amount_cents >= 0) OR
        (transaction_type = 'savings' AND amount_cents >= 0) OR
        (transaction_type = 'income' AND amount_cents <= 0)
    ),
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
