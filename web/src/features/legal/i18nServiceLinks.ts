// The words of ServiceLinks (footer links to /melden and /lizenzen).

import { defineMessages, type Translation } from "@/i18n";

const en = {
  "links.report": "Report illegal content",
  "links.licenses": "Licences",
} as const;

const de: Translation<typeof en> = {
  "links.report": "Rechtswidrige Inhalte melden",
  "links.licenses": "Lizenzen",
};

export const { useT, t } = defineMessages(en, de);
