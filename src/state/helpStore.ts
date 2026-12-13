import { create } from 'zustand';

export type GuideSection = 'start' | 'play' | 'canvas' | 'basics' | 'numbers' | 'glossary';

interface HelpState {
  open: boolean;
  section: GuideSection;
  /** Glossary term to scroll to, when opened from a label. */
  term?: string;
  openGuide: (section?: GuideSection, term?: string) => void;
  closeGuide: () => void;
}

/** The Guide drawer: how to play, the canvas, system design basics and a glossary. */
export const useHelp = create<HelpState>((set) => ({
  open: false,
  section: 'start',
  openGuide: (section = 'start', term) => set({ open: true, section, term }),
  closeGuide: () => set({ open: false, term: undefined }),
}));
