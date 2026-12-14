import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";

import {
  AUTHOR_BIO_MAX_LENGTH,
  accountSettingsSchema,
  authorBioSchema,
  normalizeAuthorBio,
  signupProfileSchema,
} from "./account-schema.ts";

const migrationSql = readFileSync(
  join(
    dirname(fileURLToPath(import.meta.url)),
    "../../migrations/profiles_author_bio.sql",
  ),
  "utf8",
);

const savedProfile = {
  author_name: "Ada Lovelace",
  username: "ada",
};

describe("author bio", () => {
  test("treats blank values as no bio and caps the length at 200", () => {
    assert.equal(AUTHOR_BIO_MAX_LENGTH, 200);
    assert.equal(normalizeAuthorBio(null), null);
    assert.equal(normalizeAuthorBio(undefined), null);
    assert.equal(normalizeAuthorBio(""), null);
    assert.equal(normalizeAuthorBio(" \n\t "), null);
    assert.equal(normalizeAuthorBio("  Hello \n there  "), "Hello \n there");

    assert.equal(authorBioSchema.safeParse("").success, true);
    assert.equal(authorBioSchema.safeParse("a".repeat(200)).success, true);
    assert.equal(authorBioSchema.safeParse("a".repeat(201)).success, false);

    assert.equal(
      accountSettingsSchema.safeParse({ ...savedProfile, bio: "" }).success,
      true,
    );
    assert.equal(
      accountSettingsSchema.safeParse({
        ...savedProfile,
        bio: "a".repeat(201),
      }).success,
      false,
    );
    assert.equal("bio" in signupProfileSchema.shape, false);
  });

  test("migration adds a nullable bio and rejects blanks and over-long text", () => {
    assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS bio text/);
    assert.match(migrationSql, /char_length\(bio\) <= 200/);
    assert.match(migrationSql, /Bio must be at most 200 characters/);
    assert.match(migrationSql, /BEFORE INSERT OR UPDATE OF bio/);
  });
});
