-- 0009: per-event registration forms + the association's real event kinds.
--  * programmes.formFields : the questions the admin defined for this event (JSON array)
--  * programme_registrations.responses : each registrant's answers, keyed by field id
--  * programmes.type : replaced with the association's own list of events

ALTER TABLE public.programmes ADD COLUMN IF NOT EXISTS "formFields" jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.programme_registrations ADD COLUMN IF NOT EXISTS responses jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.programmes DROP CONSTRAINT IF EXISTS programmes_type_check;
UPDATE public.programmes SET type = CASE type
    WHEN 'LTC' THEN 'LEADERSHIP_TRAINING_CONFERENCE'
    WHEN 'CAMP' THEN 'CONFERENCE_CAMP'
    WHEN 'CONVENTION' THEN 'CONVENTION_IN_SESSION'
    ELSE 'OTHER' END
WHERE type NOT IN ('OTHER');
ALTER TABLE public.programmes ADD CONSTRAINT programmes_type_check CHECK (type IN
    ('RA_WEEK','PARADE_COMPETITION','ASVC','CONFERENCE_IN_SESSION','CONFERENCE_CAMP',
     'CONVENTION_IN_SESSION','LEADERSHIP_TRAINING_CONFERENCE','OTHER'));
