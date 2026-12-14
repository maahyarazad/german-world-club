import { API_URL } from '@/config';

/**
 * The server sends media as paths (derivatives only, never the original); the app prefixes its API
 * origin. Lives here, not in `media-carousel.tsx`, so the looping video can use it without importing
 * the carousel that imports the looping video (feature 051). `media-carousel` still exports it.
 */
export const mediaUrl = (path: string) => (path.startsWith('http') ? path : `${API_URL}${path}`);
