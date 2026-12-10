-- CreateEnum
CREATE TYPE "MemberRole" AS ENUM ('ADMIN', 'MEMBER');
CREATE TYPE "MemberStatus" AS ENUM ('ACTIVE', 'LEFT_WITH_DUES', 'REMOVED');
CREATE TYPE "InviteStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED');
CREATE TYPE "ExpenseEntryType" AS ENUM ('EXPENSE', 'REFUND');
CREATE TYPE "SplitType" AS ENUM ('EQUAL', 'EXACT', 'PERCENTAGE', 'EXCLUSION');
CREATE TYPE "ExpenseStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DISPUTED', 'RESOLVED');
CREATE TYPE "ParticipantApproval" AS ENUM ('PENDING', 'ACCEPTED', 'DISPUTED');
CREATE TYPE "SettlementStatus" AS ENUM ('PENDING_CONFIRMATION', 'CONFIRMED', 'DISPUTED', 'CANCELLED');
CREATE TYPE "ConsentActionType" AS ENUM ('REMOVE_MEMBER', 'CHANGE_AUTO_ACCEPT');
CREATE TYPE "ConsentStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED');
CREATE TYPE "AuditEntityType" AS ENUM ('GROUP', 'MEMBER', 'INVITATION', 'EXPENSE', 'RECEIPT', 'SETTLEMENT', 'CONSENT');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" VARCHAR(255) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "password_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "groups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(120) NOT NULL,
    "description" TEXT,
    "currency" CHAR(3) NOT NULL DEFAULT 'INR',
    "auto_accept_hours" INTEGER NOT NULL DEFAULT 48,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "groups_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_groups_auto_accept_hours" CHECK ("auto_accept_hours" >= 1)
);

CREATE TABLE "group_members" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "group_id" UUID NOT NULL,
    "user_id" UUID,
    "display_name" VARCHAR(120) NOT NULL,
    "is_guest" BOOLEAN NOT NULL DEFAULT false,
    "role" "MemberRole" NOT NULL DEFAULT 'MEMBER',
    "status" "MemberStatus" NOT NULL DEFAULT 'ACTIVE',
    "joined_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "left_at" TIMESTAMPTZ(6),
    "claimed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "group_members_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_group_members_dates" CHECK ("left_at" IS NULL OR "left_at" >= "joined_at")
);

CREATE TABLE "invitations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "group_id" UUID NOT NULL,
    "guest_member_id" UUID,
    "invited_email" VARCHAR(255),
    "token_hash" CHAR(64) NOT NULL,
    "invited_by_member_id" UUID NOT NULL,
    "status" "InviteStatus" NOT NULL DEFAULT 'PENDING',
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "accepted_by_user_id" UUID,
    "accepted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invitations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "expenses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "group_id" UUID NOT NULL,
    "created_by_member_id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "notes" TEXT,
    "raw_input" TEXT,
    "total_amount_paise" BIGINT NOT NULL,
    "entry_type" "ExpenseEntryType" NOT NULL DEFAULT 'EXPENSE',
    "parent_expense_id" UUID,
    "split_type" "SplitType" NOT NULL,
    "status" "ExpenseStatus" NOT NULL DEFAULT 'PENDING',
    "expense_date" TIMESTAMPTZ(6) NOT NULL,
    "auto_accept_at" TIMESTAMPTZ(6) NOT NULL,
    "idempotency_key" VARCHAR(128),
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(6),
    "deleted_by_member_id" UUID,
    "delete_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "expenses_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_expenses_amount_type" CHECK (
        ("entry_type" = 'EXPENSE' AND "total_amount_paise" > 0)
        OR ("entry_type" = 'REFUND' AND "total_amount_paise" < 0 AND "parent_expense_id" IS NOT NULL)
    )
);

CREATE TABLE "expense_payers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "expense_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "paid_amount_paise" BIGINT NOT NULL,

    CONSTRAINT "expense_payers_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "expense_splits" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "expense_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "owed_amount_paise" BIGINT NOT NULL,
    "percentage_bps" INTEGER,
    "approval_status" "ParticipantApproval" NOT NULL DEFAULT 'PENDING',
    "dispute_reason" TEXT,
    "responded_at" TIMESTAMPTZ(6),

    CONSTRAINT "expense_splits_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "expense_receipts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "expense_id" UUID NOT NULL,
    "uploaded_by_member_id" UUID NOT NULL,
    "storage_key" TEXT NOT NULL,
    "original_filename" VARCHAR(255) NOT NULL,
    "mime_type" VARCHAR(100) NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expense_receipts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_expense_receipts_size" CHECK ("size_bytes" > 0 AND "size_bytes" <= 5242880)
);

CREATE TABLE "settlements" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "group_id" UUID NOT NULL,
    "from_member_id" UUID NOT NULL,
    "to_member_id" UUID NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "payment_note" VARCHAR(255),
    "payer_confirmed" BOOLEAN NOT NULL DEFAULT false,
    "payer_confirmed_at" TIMESTAMPTZ(6),
    "receiver_confirmed" BOOLEAN NOT NULL DEFAULT false,
    "receiver_confirmed_at" TIMESTAMPTZ(6),
    "status" "SettlementStatus" NOT NULL DEFAULT 'PENDING_CONFIRMATION',
    "dispute_reason" TEXT,
    "created_by_member_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "settlements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_settlements_distinct_members" CHECK ("from_member_id" <> "to_member_id"),
    CONSTRAINT "chk_settlements_positive_amount" CHECK ("amount_paise" > 0)
);

CREATE TABLE "admin_consent_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "group_id" UUID NOT NULL,
    "requested_by_member_id" UUID NOT NULL,
    "target_member_id" UUID,
    "action_type" "ConsentActionType" NOT NULL,
    "payload" JSONB NOT NULL,
    "required_approvals" INTEGER NOT NULL,
    "approved_by_member_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "status" "ConsentStatus" NOT NULL DEFAULT 'PENDING',
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_consent_requests_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "notifications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "group_id" UUID NOT NULL,
    "recipient_member_id" UUID NOT NULL,
    "type" VARCHAR(64) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "body" TEXT NOT NULL,
    "entity_type" "AuditEntityType",
    "entity_id" UUID,
    "read_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "group_id" UUID NOT NULL,
    "actor_member_id" UUID,
    "actor_user_id" UUID,
    "entity_type" "AuditEntityType" NOT NULL,
    "entity_id" UUID NOT NULL,
    "action" VARCHAR(64) NOT NULL,
    "before_state" JSONB,
    "after_state" JSONB,
    "metadata" JSONB,
    "prev_hash" CHAR(64),
    "entry_hash" CHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- Standard Indexes
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");
CREATE INDEX "idx_sessions_user" ON "sessions"("user_id");
CREATE INDEX "idx_sessions_expires" ON "sessions"("expires_at");
CREATE INDEX "idx_groups_created_by" ON "groups"("created_by_user_id");
CREATE INDEX "idx_group_members_group_status" ON "group_members"("group_id", "status");
CREATE INDEX "idx_group_members_user" ON "group_members"("user_id");
CREATE UNIQUE INDEX "invitations_token_hash_key" ON "invitations"("token_hash");
CREATE INDEX "idx_invitations_group_status" ON "invitations"("group_id", "status");
CREATE INDEX "idx_invitations_expires" ON "invitations"("expires_at");
CREATE INDEX "idx_expenses_group_date" ON "expenses"("group_id", "expense_date" DESC);
CREATE INDEX "idx_expenses_group_status_deleted" ON "expenses"("group_id", "status", "deleted_at");
CREATE INDEX "idx_expenses_parent" ON "expenses"("parent_expense_id");
CREATE UNIQUE INDEX "uq_expense_payers_expense_member" ON "expense_payers"("expense_id", "member_id");
CREATE INDEX "idx_expense_payers_member" ON "expense_payers"("member_id");
CREATE UNIQUE INDEX "uq_expense_splits_expense_member" ON "expense_splits"("expense_id", "member_id");
CREATE INDEX "idx_expense_splits_member_status" ON "expense_splits"("member_id", "approval_status");
CREATE INDEX "idx_expense_receipts_expense" ON "expense_receipts"("expense_id");
CREATE INDEX "idx_settlements_group_status" ON "settlements"("group_id", "status");
CREATE INDEX "idx_settlements_from_to" ON "settlements"("from_member_id", "to_member_id");
CREATE INDEX "idx_consent_group_status" ON "admin_consent_requests"("group_id", "status");
CREATE INDEX "idx_notifications_recipient" ON "notifications"("recipient_member_id", "read_at", "created_at" DESC);
CREATE INDEX "idx_audit_logs_group_created" ON "audit_logs"("group_id", "created_at" DESC);
CREATE INDEX "idx_audit_logs_entity" ON "audit_logs"("entity_type", "entity_id");

-- Partial Indexes
CREATE UNIQUE INDEX "uq_group_members_group_user" ON "group_members"("group_id", "user_id") WHERE "user_id" IS NOT NULL;
CREATE UNIQUE INDEX "uq_expenses_idempotency" ON "expenses"("group_id", "created_by_member_id", "idempotency_key") WHERE "idempotency_key" IS NOT NULL;
CREATE INDEX "idx_expenses_pending_auto_accept" ON "expenses"("auto_accept_at") WHERE "status" = 'PENDING' AND "deleted_at" IS NULL;

-- Foreign Keys
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "groups" ADD CONSTRAINT "groups_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_guest_member_id_fkey" FOREIGN KEY ("guest_member_id") REFERENCES "group_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_invited_by_member_id_fkey" FOREIGN KEY ("invited_by_member_id") REFERENCES "group_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_accepted_by_user_id_fkey" FOREIGN KEY ("accepted_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_created_by_member_id_fkey" FOREIGN KEY ("created_by_member_id") REFERENCES "group_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_deleted_by_member_id_fkey" FOREIGN KEY ("deleted_by_member_id") REFERENCES "group_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_parent_expense_id_fkey" FOREIGN KEY ("parent_expense_id") REFERENCES "expenses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "expense_payers" ADD CONSTRAINT "expense_payers_expense_id_fkey" FOREIGN KEY ("expense_id") REFERENCES "expenses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expense_payers" ADD CONSTRAINT "expense_payers_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "group_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "expense_splits" ADD CONSTRAINT "expense_splits_expense_id_fkey" FOREIGN KEY ("expense_id") REFERENCES "expenses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expense_splits" ADD CONSTRAINT "expense_splits_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "group_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "expense_receipts" ADD CONSTRAINT "expense_receipts_expense_id_fkey" FOREIGN KEY ("expense_id") REFERENCES "expenses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expense_receipts" ADD CONSTRAINT "expense_receipts_uploaded_by_member_id_fkey" FOREIGN KEY ("uploaded_by_member_id") REFERENCES "group_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_from_member_id_fkey" FOREIGN KEY ("from_member_id") REFERENCES "group_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_to_member_id_fkey" FOREIGN KEY ("to_member_id") REFERENCES "group_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_created_by_member_id_fkey" FOREIGN KEY ("created_by_member_id") REFERENCES "group_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "admin_consent_requests" ADD CONSTRAINT "admin_consent_requests_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "admin_consent_requests" ADD CONSTRAINT "admin_consent_requests_requested_by_member_id_fkey" FOREIGN KEY ("requested_by_member_id") REFERENCES "group_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "admin_consent_requests" ADD CONSTRAINT "admin_consent_requests_target_member_id_fkey" FOREIGN KEY ("target_member_id") REFERENCES "group_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_recipient_member_id_fkey" FOREIGN KEY ("recipient_member_id") REFERENCES "group_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_member_id_fkey" FOREIGN KEY ("actor_member_id") REFERENCES "group_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Append-Only Immutability Trigger on audit_logs
CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'audit_logs is append-only: % operations are forbidden', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_logs_immutable
BEFORE UPDATE OR DELETE ON "audit_logs"
FOR EACH ROW
EXECUTE FUNCTION prevent_audit_log_mutation();
