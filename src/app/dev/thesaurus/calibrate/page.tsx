import { notFound } from "next/navigation";

import { ThesaurusCalibration } from "./calibration";

export default function ThesaurusCalibratePage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <ThesaurusCalibration />;
}
