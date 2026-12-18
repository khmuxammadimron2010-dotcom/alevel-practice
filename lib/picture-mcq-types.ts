// Types shared by the picture multiple-choice importer (server) and its upload form (browser). Pure types: no imports, so a client
// component may import this file (it must not import anything under lib/admin).
export type PictureMcqImportSummary = {
  created: number;
  updated: number;
  newTopics: number;
  perTopic: { topic: string; level: string; count: number }[];
  checkOnly: boolean; // true = nothing was saved (the "Check the file" button)
};

/** What the upload route sends back to the import page. */
export type PictureMcqImportState = {
  fatal?: string; // a problem with the whole file (or the save): nothing was imported
  errors?: string[]; // problems found inside the file (first 100): nothing was imported
  summary?: PictureMcqImportSummary & { total: number; subject: string; letters: Record<string, number> };
};
