import { useCallback, useEffect, useState } from 'react';
import {
  archiveSpotlightEcosystem,
  fetchEcosystemSpotlights,
  fetchSpotlightDetail,
  peekSpotlightDetailCache,
  peekSpotlightsCache,
  type EmergingCandidateDto,
  type SpotlightDetailDto,
  type SpotlightSummaryDto,
} from '../lib/ecosystem-spotlights-api';
import type { LangCode } from '../types/api';

export const SPOTLIGHT_PREFIX = 'eco:';

export function useEcosystemSpotlights(
  activeSlug: string,
  lang: LangCode,
  onSelectSlug: (slug: string) => void,
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void,
) {
  const initList = peekSpotlightsCache(lang);
  const [spotlights, setSpotlights] = useState<SpotlightSummaryDto[]>(() => initList?.spotlights ?? []);
  const [candidates, setCandidates] = useState<EmergingCandidateDto[]>(() => initList?.emerging_candidates ?? []);
  const spotlightSlug = activeSlug.startsWith(SPOTLIGHT_PREFIX) ? activeSlug.slice(SPOTLIGHT_PREFIX.length) : null;
  const [spotlightDetail, setSpotlightDetail] = useState<SpotlightDetailDto | null>(() =>
    spotlightSlug ? peekSpotlightDetailCache(spotlightSlug, lang) ?? null : null,
  );
  const [loadingSpotlight, setLoadingSpotlight] = useState(false);

  const reloadSpotlights = useCallback(async (force = false) => {
    try {
      const res = await fetchEcosystemSpotlights(lang, force);
      setSpotlights(res.spotlights || []);
      setCandidates(res.emerging_candidates || []);
    } catch { /* non-blocking */ }
  }, [lang]);

  const reloadSpotlightDetail = useCallback(async (targetSlug?: string) => {
    const slug = targetSlug || spotlightSlug;
    if (!slug) return;
    try {
      const d = await fetchSpotlightDetail(slug, lang, true);
      setSpotlightDetail(d);
    } catch { /* non-blocking */ }
  }, [lang, spotlightSlug]);

  useEffect(() => {
    void reloadSpotlights(false);
  }, [reloadSpotlights]);

  useEffect(() => {
    if (!spotlightSlug) {
      setSpotlightDetail(null);
      setLoadingSpotlight(false);
      return;
    }
    let cancelled = false;
    const cached = peekSpotlightDetailCache(spotlightSlug, lang);
    if (cached) {
      setSpotlightDetail(cached);
      setLoadingSpotlight(false);
    } else {
      setLoadingSpotlight(true);
    }
    fetchSpotlightDetail(spotlightSlug, lang)
      .then((d) => { if (!cancelled) setSpotlightDetail(d); })
      .catch(() => { if (!cancelled && !cached) setSpotlightDetail(null); })
      .finally(() => { if (!cancelled) setLoadingSpotlight(false); });
    return () => { cancelled = true; };
  }, [spotlightSlug, lang]);

  const handleArchiveSpotlight = useCallback(async (slug: string) => {
    try {
      await archiveSpotlightEcosystem(slug);
      onToast('已归档该生态板块', 'info');
      onSelectSlug('overview');
      await reloadSpotlights(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '归档失败', 'error');
    }
  }, [onSelectSlug, onToast, reloadSpotlights]);

  return {
    spotlights,
    candidates,
    spotlightSlug,
    spotlightDetail,
    loadingSpotlight,
    reloadSpotlights,
    reloadSpotlightDetail,
    handleArchiveSpotlight,
  };
}
