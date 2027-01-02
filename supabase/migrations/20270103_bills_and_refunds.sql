-- Lets an import confirm the month of a fixed bill, and money that came back count as
-- less spending instead of income. Changes no existing row.
BEGIN;

-- On income: the expense this money pays back. Not a foreign key, so deleting that expense
-- and undoing it keeps the link. While the expense is missing, this is ordinary income.
ALTER TABLE public.expenses ADD COLUMN refund_of UUID;
ALTER TABLE public.expenses ADD CONSTRAINT check_refund_income CHECK (refund_of IS NULL OR transaction_type = 'income');

CREATE OR REPLACE FUNCTION public.save_import(p JSONB)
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

COMMIT;
