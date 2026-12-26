import { notFound } from "next/navigation";

import { ThesaurusHarness } from "./thesaurus-harness";

export default function ThesaurusDevPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <ThesaurusHarness />;
}
