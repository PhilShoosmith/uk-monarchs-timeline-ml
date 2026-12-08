import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { MonarchFamily } from '../data/monarchFamilies';
import { TenureHighlightsData } from '../data/tenureHighlights';

const memoryCache: Record<string, Record<string, string>> = {};

function getCacheKey(text: string): string {
  // Simple hash or short slice for localStorage key
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash << 5) - hash + text.charCodeAt(i);
    hash |= 0;
  }
  return `ft_tr_${Math.abs(hash)}`;
}

export function getCachedTranslation(text: string, lang: string): string | null {
  if (!text || lang === 'en') return text;
  if (memoryCache[lang]?.[text]) {
    return memoryCache[lang][text];
  }
  try {
    const key = `${lang}_${getCacheKey(text)}`;
    const stored = localStorage.getItem(key);
    if (stored) {
      if (!memoryCache[lang]) memoryCache[lang] = {};
      memoryCache[lang][text] = stored;
      return stored;
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

export function saveCachedTranslation(text: string, lang: string, translation: string): void {
  if (!text || !translation) return;
  if (!memoryCache[lang]) memoryCache[lang] = {};
  memoryCache[lang][text] = translation;
  try {
    const key = `${lang}_${getCacheKey(text)}`;
    localStorage.setItem(key, translation);
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Translates an array of English texts into the target language via the server API
 */
export async function batchTranslateTexts(
  texts: string[],
  targetLangCode: string
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  if (!texts || texts.length === 0) return result;

  if (targetLangCode === 'en') {
    texts.forEach((t) => (result[t] = t));
    return result;
  }

  const supportedLangs = new Set(['fr', 'es', 'zh', 'ar', 'hi', 'ja']);
  if (!supportedLangs.has(targetLangCode)) {
    texts.forEach((t) => (result[t] = t));
    return result;
  }

  // Find strings needing translation
  const neededSet = new Set<string>();
  texts.forEach((t) => {
    const cached = getCachedTranslation(t, targetLangCode);
    if (cached) {
      result[t] = cached;
    } else if (t) {
      neededSet.add(t);
    }
  });

  const needed = Array.from(neededSet);
  if (needed.length === 0) {
    return result;
  }

  try {
    const CHUNK_SIZE = 50;
    for (let i = 0; i < needed.length; i += CHUNK_SIZE) {
      const chunk = needed.slice(i, i + CHUNK_SIZE);
      const response = await fetch('/api/gemini/translate-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          texts: chunk,
          targetLangCode,
        }),
      });

      if (!response.ok) {
        throw new Error(`Translation server responded with status ${response.status}`);
      }

      const data: { translations?: Record<string, string> } = await response.json();
      if (data?.translations && typeof data.translations === 'object') {
        Object.entries(data.translations).forEach(([k, v]) => {
          const val = String(v);
          saveCachedTranslation(k, targetLangCode, val);
          result[k] = val;
        });
      }
    }
  } catch (err) {
    console.error('Error translating texts batch:', err);
  }

  // Fallback for any remaining un-translated
  needed.forEach((t) => {
    if (!result[t]) {
      result[t] = getCachedTranslation(t, targetLangCode) || t;
    }
  });

  return result;
}

/**
 * Hook to translate a dynamic text string on screen, falling back to i18n dictionary, local cache, or live translation
 */
export function useAutoTranslate(text: string | undefined): string {
  const { t, i18n } = useTranslation();
  const currentLang = i18n.language || 'en';

  const [translated, setTranslated] = useState<string>(() => {
    if (!text) return '';
    if (currentLang === 'en') return text;
    const fromI18n = t(text);
    if (fromI18n !== text) return fromI18n;
    const cached = getCachedTranslation(text, currentLang);
    return cached || text;
  });

  useEffect(() => {
    if (!text) {
      setTranslated('');
      return;
    }

    if (currentLang === 'en') {
      setTranslated(text);
      return;
    }

    const fromI18n = t(text);
    if (fromI18n !== text) {
      setTranslated(fromI18n);
      return;
    }

    const cached = getCachedTranslation(text, currentLang);
    if (cached) {
      setTranslated(cached);
      return;
    }

    let isMounted = true;
    batchTranslateTexts([text], currentLang).then((res) => {
      if (isMounted && res[text]) {
        setTranslated(res[text]);
      }
    });

    return () => {
      isMounted = false;
    };
  }, [text, currentLang, t]);

  return translated;
}

/**
 * Hook to auto-translate all information content on the Monarch Family Tree screen for the active monarch
 */
export function useMonarchScreenAutoTranslate(
  family: MonarchFamily | undefined,
  tenure: TenureHighlightsData | undefined
) {
  const { t, i18n } = useTranslation();
  const currentLang = i18n.language || 'en';
  const [, setVersion] = useState(0);
  const activeBatchRef = useRef<string>('');

  useEffect(() => {
    if (currentLang === 'en') return;

    // Collect all information texts on screen
    const textsToTranslate: string[] = [];

    if (family?.notes) textsToTranslate.push(family.notes);
    if (family?.parents?.father?.notes) textsToTranslate.push(family.parents.father.notes);
    if (family?.parents?.mother?.notes) textsToTranslate.push(family.parents.mother.notes);

    family?.spouses?.forEach((sg) => {
      if (sg.spouse?.notes) textsToTranslate.push(sg.spouse.notes);
      sg.children?.forEach((c) => {
        if (c.notes) textsToTranslate.push(c.notes);
      });
    });

    family?.otherChildren?.forEach((c) => {
      if (c.notes) textsToTranslate.push(c.notes);
    });

    if (tenure?.contemporaryContext) textsToTranslate.push(tenure.contemporaryContext);
    tenure?.keyHighlights?.forEach((kh) => textsToTranslate.push(kh));

    const leaders = [
      ...(tenure?.ukPrimeMinisters || []),
      ...(tenure?.usPresidents || []),
      ...(tenure?.frenchRulers || []),
    ];
    leaders.forEach((l) => {
      if (l.title) textsToTranslate.push(l.title);
      if (l.partyOrDynasty) textsToTranslate.push(l.partyOrDynasty);
      if (l.note) textsToTranslate.push(l.note);
    });

    // Filter out texts that already have an i18n dictionary entry or cache entry
    const unTranslated = textsToTranslate.filter((txt) => {
      if (!txt) return false;
      const dict = t(txt);
      if (dict !== txt) return false;
      return !getCachedTranslation(txt, currentLang);
    });

    if (unTranslated.length === 0) return;

    const batchKey = `${currentLang}_${unTranslated.join('|||')}`;
    if (activeBatchRef.current === batchKey) return;
    activeBatchRef.current = batchKey;

    let isMounted = true;
    batchTranslateTexts(unTranslated, currentLang).then(() => {
      if (isMounted) {
        setVersion((v) => v + 1);
      }
    });

    return () => {
      isMounted = false;
    };
  }, [family, tenure, currentLang, t]);

  // Helper function to get the translated version of any text
  const tr = (text: string | undefined): string => {
    if (!text) return '';
    if (currentLang === 'en') return text;
    const fromI18n = t(text);
    if (fromI18n !== text) return fromI18n;
    return getCachedTranslation(text, currentLang) || text;
  };

  return { tr };
}
