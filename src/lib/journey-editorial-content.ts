import atlasData from "../data/journey-atlas-destinations.json";
import copy from "../data/journey-v3-copy.json";
import { readFileSync } from "node:fs";

// Local preview only: chapters awaiting Florin's approval are never part of the committed data.
const extraPath = import.meta.env.DEV ? process.env.VNM_PRIVATE_EXTRA_CHAPTERS : undefined;
const previewExtra: any = extraPath ? JSON.parse(readFileSync(extraPath, "utf8")) : null;

type EditorialSection = { heading: string; text: string };
type EditorialEntry = {
  status: "rewrite" | "principal" | "keep-intro" | "year-entry";
  intro: string;
  note?: string;
  link?: string;
  sections?: EditorialSection[];
  private_register?: string;
};

const source = { ...(copy as Record<string, EditorialEntry>), ...(previewExtra?.copy || {}) } as Record<string, EditorialEntry>;
const destinations = [...atlasData.destinations, ...(previewExtra?.destinations || [])] as Array<{ id: string; name: string; years: string[]; countryCode: string }>;
const expected = destinations.flatMap((place) => place.years.map((year) => `${place.id}-${year}`));
const keys = Object.keys(source);
const missing = expected.filter((key) => !source[key]);
const extra = keys.filter((key) => !expected.includes(key));
const expectedHeadings = ["History & architecture", "Museums & landmarks", "Food & local life"];

if (missing.length || extra.length || keys.length !== expected.length) {
  throw new Error(`Journey editorial coverage mismatch; missing=${missing.join(",")}; extra=${extra.join(",")}`);
}

for (const [key, record] of Object.entries(source)) {
  if (!record.intro?.trim()) throw new Error(`Journey editorial record ${key} has no introduction`);
  if (record.status === "year-entry") {
    if (record.sections?.length) throw new Error(`London year entry ${key} must link to the principal story, not repeat sections`);
    if (!record.link) throw new Error(`London year entry ${key} has no principal-story link`);
    continue;
  }
  if (!record.sections || record.sections.length !== 3 || record.sections.some((section, index) => section.heading !== expectedHeadings[index] || !section.text?.trim())) {
    throw new Error(`Journey editorial record ${key} must have the three complete sections in canonical order`);
  }
}

export const journeyEditorialRecords = expected.map((key) => {
  const [id, year] = [key.slice(0, key.lastIndexOf("-")), key.slice(key.lastIndexOf("-") + 1)];
  const place = destinations.find((destination) => destination.id === id && destination.years.includes(year))!;
  const record = source[key];
  return {
    ...record,
    id: key,
    mapId: id,
    name: place.name,
    year,
    yearLabel: year,
    sections: record.sections || [],
    // private_register is retained in the source JSON for editorial QA only.
    // It is intentionally omitted from the public record.
    private_register: undefined,
  };
});

export const journeyEditorialByKey = new Map(journeyEditorialRecords.map((record) => [record.id, record]));
