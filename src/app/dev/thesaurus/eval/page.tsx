import { notFound } from "next/navigation";

import { ThesaurusEvalResults } from "./eval-results";

export default function ThesaurusEvalPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <ThesaurusEvalResults />;
}
