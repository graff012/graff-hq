CREATE TABLE "CareerPreference" (
    "ownerId" UUID NOT NULL,
    "roles" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "skills" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "areaId" VARCHAR(6),
    "remote" BOOLEAN NOT NULL DEFAULT FALSE,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "CareerPreference_pkey" PRIMARY KEY ("ownerId"),
    CONSTRAINT "CareerPreference_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CareerPreference_areaId_check" CHECK ("areaId" IS NULL OR "areaId" = 'all' OR "areaId" ~ '^[1-9][0-9]{0,5}$'),
    CONSTRAINT "CareerPreference_roles_count" CHECK (cardinality("roles") <= 10),
    CONSTRAINT "CareerPreference_skills_count" CHECK (cardinality("skills") <= 10)
);
