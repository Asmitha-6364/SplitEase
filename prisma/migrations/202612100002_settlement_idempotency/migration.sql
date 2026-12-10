ALTER TABLE "settlements" ADD COLUMN "idempotency_key" VARCHAR(128);

CREATE UNIQUE INDEX "uq_settlements_group_idempotency"
ON "settlements"("group_id", "idempotency_key")
WHERE "idempotency_key" IS NOT NULL;
