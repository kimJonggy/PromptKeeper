-- PromptKeeper 2.0 - Sync fixes migration
-- Migration: 002_sync_fixes.sql
-- - Adds bookmark resources + bookmarks table
-- - Adds collection tombstones + prompt pin/status columns
-- - Uses server time for updated_at so device clock skew cannot break pull

-- 1. Allow bookmark resources
ALTER TABLE public.resources DROP CONSTRAINT IF EXISTS resources_type_check;
ALTER TABLE public.resources
  ADD CONSTRAINT resources_type_check CHECK (type IN ('prompt', 'repo', 'bookmark'));

-- 2. Bookmarks
CREATE TABLE IF NOT EXISTS public.bookmarks (
  resource_id UUID PRIMARY KEY REFERENCES public.resources(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  url TEXT NOT NULL DEFAULT '',
  title TEXT DEFAULT '',
  domain TEXT DEFAULT '',
  description TEXT DEFAULT '',
  personal_notes TEXT DEFAULT '',
  category TEXT NOT NULL DEFAULT 'General',
  tags TEXT[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'inbox',
  is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  linked_prompt_ids TEXT[] DEFAULT '{}',
  linked_repo_ids TEXT[] DEFAULT '{}'
);

ALTER TABLE public.bookmarks ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view their own bookmarks" ON public.bookmarks
  FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert their own bookmarks" ON public.bookmarks
  FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can update their own bookmarks" ON public.bookmarks
  FOR UPDATE USING (auth.uid() = user_id);
CREATE POLICY "Users can delete their own bookmarks" ON public.bookmarks
  FOR DELETE USING (auth.uid() = user_id);

-- 3. Prompt pin/status fields
ALTER TABLE public.prompts ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.prompts ADD COLUMN IF NOT EXISTS status TEXT;

-- 4. Collection and link tombstones
ALTER TABLE public.collections ADD COLUMN IF NOT EXISTS is_deleted BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.resource_collections ADD COLUMN IF NOT EXISTS is_deleted BOOLEAN NOT NULL DEFAULT FALSE;

-- 5. Server-side updated_at (fixes device clock skew and stale timestamps)
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = timezone('utc'::text, now());
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS set_resources_updated_at ON public.resources;
CREATE TRIGGER set_resources_updated_at
  BEFORE INSERT OR UPDATE ON public.resources
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS set_collections_updated_at ON public.collections;
CREATE TRIGGER set_collections_updated_at
  BEFORE INSERT OR UPDATE ON public.collections
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_bookmarks_user ON public.bookmarks (user_id);
CREATE INDEX IF NOT EXISTS idx_prompt_versions_user_prompt ON public.prompt_versions (user_id, prompt_id);
