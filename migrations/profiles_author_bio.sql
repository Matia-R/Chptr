-- Optional public bio on the author profile. Null means no bio, so existing
-- profiles stay unchanged. Blank values are stored as null.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS bio text;

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_bio_length;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_bio_length CHECK (
    bio IS NULL
    OR (
      char_length(bio) <= 200
      AND char_length(
        regexp_replace(bio, '^[[:space:]]+|[[:space:]]+$', '', 'g')
      ) > 0
    )
  );

CREATE OR REPLACE FUNCTION public.normalize_profile_bio()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.bio IS NOT NULL THEN
    NEW.bio := NULLIF(
      regexp_replace(NEW.bio, '^[[:space:]]+|[[:space:]]+$', '', 'g'),
      ''
    );
    IF NEW.bio IS NOT NULL AND char_length(NEW.bio) > 200 THEN
      RAISE EXCEPTION 'Bio must be at most 200 characters'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS profiles_normalize_bio ON public.profiles;
CREATE TRIGGER profiles_normalize_bio
  BEFORE INSERT OR UPDATE OF bio
  ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.normalize_profile_bio();
