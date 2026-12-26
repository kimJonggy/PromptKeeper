-- PromptKeeper 2.0 - Persist profile fields that were previously UI-only
-- Migration: 003_profile_fields.sql

ALTER TABLE public.prompts ADD COLUMN IF NOT EXISTS color TEXT NOT NULL DEFAULT '';

ALTER TABLE public.repositories ADD COLUMN IF NOT EXISTS color TEXT NOT NULL DEFAULT '';
ALTER TABLE public.repositories ADD COLUMN IF NOT EXISTS sub_category TEXT NOT NULL DEFAULT '';
ALTER TABLE public.repositories ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT '';
ALTER TABLE public.repositories ADD COLUMN IF NOT EXISTS custom_title TEXT NOT NULL DEFAULT '';
ALTER TABLE public.repositories ADD COLUMN IF NOT EXISTS latest_release TEXT NOT NULL DEFAULT '';

ALTER TABLE public.bookmarks ADD COLUMN IF NOT EXISTS color TEXT NOT NULL DEFAULT '';
ALTER TABLE public.bookmarks ADD COLUMN IF NOT EXISTS sub_category TEXT NOT NULL DEFAULT '';
