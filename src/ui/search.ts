import type { Card, Collection, Id, StaxState } from "@/shared/types";
import { getCollectionPathTitles } from "@/shared/stateOps";

export type SearchResult = {
  collections: Array<{ collection: Collection; path: string }>;
  cards: Array<{ card: Card; path: string; domain: string }>;
};

export function searchState(state: StaxState, query: string): SearchResult {
  const q = query.trim().toLowerCase();
  if (!q) return { collections: [], cards: [] };

  const collections: SearchResult["collections"] = [];
  const cards: SearchResult["cards"] = [];

  for (const id of Object.keys(state.collectionsById) as Id[]) {
    const c = state.collectionsById[id];
    if (!c) continue;
    const hay = `${c.title}`.toLowerCase();
    if (hay.includes(q)) collections.push({ collection: c, path: getCollectionPathTitles(state, c.id).join(" / ") });
  }

  for (const id of Object.keys(state.cardsById) as Id[]) {
    const card = state.cardsById[id];
    if (!card) continue;
    const hay = `${card.title} ${card.description} ${card.url}`.toLowerCase();
    if (!hay.includes(q)) continue;
    let domain = "";
    try {
      domain = new URL(card.url).hostname;
    } catch {
      domain = "";
    }
    cards.push({
      card,
      domain,
      path: getCollectionPathTitles(state, card.collectionId).join(" / ")
    });
  }

  collections.sort((a, b) => a.path.localeCompare(b.path));
  cards.sort((a, b) => (a.domain + a.card.title).localeCompare(b.domain + b.card.title));
  return { collections, cards };
}

