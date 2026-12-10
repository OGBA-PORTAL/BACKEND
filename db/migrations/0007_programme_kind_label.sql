-- 0007: events can have a custom kind name ("Quiz competition", "Sports day") when the type is OTHER.
-- Annual dues are not events; they are no longer offered as a programme kind (existing check constraint left as is).
ALTER TABLE public.programmes ADD COLUMN IF NOT EXISTS "kindLabel" text;
