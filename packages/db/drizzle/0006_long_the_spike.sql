-- Реферальная программа (этап P5): у аккаунта появляется персональный код и
-- ссылка на пригласившего.
--
-- Порядок такой, а не «ADD COLUMN ... NOT NULL» одной строкой: в живой базе уже
-- есть аккаунты, а колонка «обязательная, но пустая» для них невозможна.
-- Поэтому 1) добавляем колонку свободной, 2) заполняем существующих,
-- 3) только потом закручиваем NOT NULL и уникальность. Повторного прогона
-- миграции журнал drizzle-kit не даст, так что условности внутри не нужны.
ALTER TABLE "accounts" ADD COLUMN "referral_code" text;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "referred_by" uuid;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_referred_by_accounts_id_fk" FOREIGN KEY ("referred_by") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Backfill кодов для аккаунтов, созданных до реферальной программы.
--
-- Тот же алфавит и та же длина, что выдаёт `generateReferralCode` из
-- `@seoart/auth`: 8 символов A–Z0–9, чтобы коды «старых» и «новых» аккаунтов
-- ничем не отличались. Каждому кандидату проверяем занятость и при совпадении
-- берём следующий: на 36^8 ≈ 2,8 трлн вариантов коллизия редка, но миграция
-- обязана завершиться успешно, а не упасть на ней.
DO $$
DECLARE
  account_row RECORD;
  alphabet text := 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  candidate text;
  attempts integer;
BEGIN
  FOR account_row IN
    SELECT id FROM accounts WHERE referral_code IS NULL ORDER BY id
  LOOP
    candidate := '';
    attempts := 0;
    LOOP
      attempts := attempts + 1;
      candidate := '';
      FOR position IN 1..8 LOOP
        candidate := candidate ||
          substr(alphabet, 1 + (floor(random() * 36))::integer, 1);
      END LOOP;
      IF NOT EXISTS (SELECT 1 FROM accounts WHERE referral_code = candidate) THEN
        EXIT;
      END IF;
      IF attempts >= 100 THEN
        RAISE EXCEPTION 'Не удалось выдать уникальный реферальный код для аккаунта %', account_row.id;
      END IF;
    END LOOP;
    UPDATE accounts SET referral_code = candidate WHERE id = account_row.id;
  END LOOP;
END $$;--> statement-breakpoint
ALTER TABLE "accounts" ALTER COLUMN "referral_code" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_referral_code_unique" UNIQUE("referral_code");
