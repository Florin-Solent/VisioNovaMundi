const publicSections = (sections: any[] = []) => sections.filter((section) =>
  section.text?.trim()
  && !/tentative frame|question for my memory|private review|if confirmed|neither candidate/i.test(`${section.heading} ${section.text}`),
);

const yearTokens = (label = "") => label.split(/[·,–-]/).map((year) => year.trim()).filter(Boolean);
const privateEditorialText = /\b(?:archive|album|evidence|place reference|location label|photo entry|post date|post dated|record period|candidate|source date|date not established|unverified|documented|supported moments|surviving post)\b|(?:does not|not) (?:establish|identify|prove|claim)|place label|location tag|records? my visit|no additional .* attached/i;
const reviewDisclaimer = /\b(?:you|your|yours|yourself)\b|without claiming|not a claimed itinerary|not presented as|not a claim that I visited|not a claim about|not evidence that I|venue labels do not confirm|not attached to my entry|no meal is attached|without a personal recollection|not attributed to my visit|rather than attaching my visit/i;
const cleanParagraph = (value = "") => value
  .split(/(?<=[.!?])\s+/)
  .filter((sentence) => !privateEditorialText.test(sentence))
  .filter((sentence) => !reviewDisclaimer.test(sentence))
  .filter((sentence, index, all) => {
    const key = sentence.normalize("NFC").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim().toLocaleLowerCase();
    return all.findIndex((candidate) => candidate.normalize("NFC").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim().toLocaleLowerCase() === key) === index;
  })
  .join(" ")
  .trim();
const cleanSections = (sections: any[] = []) => publicSections(sections)
  .map((section) => ({ ...section, text: cleanParagraph(section.text) }))
  .filter((section) => section.text && !privateEditorialText.test(section.heading));
const genericFirstPerson = /^I (?:remember )?visiting .+(?:around|in) 20\d{2}\.?$/i;
const cleanFirstPerson = (value = "") => value
  .split(/(?<=[.!?])\s+/)
  .filter((sentence) => !privateEditorialText.test(sentence)
    && !genericFirstPerson.test(sentence.trim())
    && !/^(?:I visited .+\. )?Here I place that journey alongside the history and cultural life of the place\.?$/i.test(sentence.trim())
    && !/\b(?:original photographs?|illustrative reference|lost (?:photos|photographs)|not recorded|not recalled|not remembered|no surviving photograph|specific personal experience)\b/i.test(sentence))
  .join(" ")
  .trim();

export const createPublicJourneyStories = (authored: any[], storyBank: any[], placeContexts: any[]) => {
  const cleanedAuthored = authored.map((story) => ({
    ...story,
    firstPerson: /^This chapter places .+ in its wider cultural context\./i.test(story.firstPerson || "") ? "" : cleanFirstPerson(story.firstPerson),
    narrative: cleanParagraph(story.narrative || ""),
    archiveSummary: undefined,
    sections: cleanSections(story.sections || []),
  }));

  const merged = cleanedAuthored.map((story) => {
    const related = storyBank.filter((bankStory) => {
      const samePlace = story.id === bankStory.mapId || story.mapId === bankStory.mapId || story.id === bankStory.id;
      const sharedYear = yearTokens(story.yearLabel).some((year) => yearTokens(bankStory.yearLabel).includes(year));
      return samePlace && sharedYear;
    });
    return {
      ...story,
      sections: [
        ...story.sections,
        ...related.map((item) => ({ heading: `Cultural story · ${item.yearLabel}`, text: item.narrative })),
      ],
    };
  });

  const coveredBankStories = new Set(merged.flatMap((story) => storyBank
    .filter((item) => (story.id === item.mapId || story.mapId === item.mapId || story.id === item.id)
      && yearTokens(story.yearLabel).some((year) => yearTokens(item.yearLabel).includes(year)))
    .map((item) => item.id)));
  const unmatchedBank = storyBank.filter((story) => !coveredBankStories.has(story.id)).map((story) => ({
    ...story,
    firstPerson: cleanFirstPerson(story.firstPerson || ""),
    narrative: cleanParagraph(story.narrative || ""),
    sections: cleanSections(story.sections || []),
  }));
  const coveredIds = new Set([...merged, ...unmatchedBank].flatMap((story) => [story.id, story.mapId].filter(Boolean)));
  const supplemental = placeContexts.filter((place) => !coveredIds.has(place.id)).map((place) => ({
    id: place.id,
    mapId: place.id,
    name: place.name,
    yearLabel: place.years?.length ? place.years.join(" · ") : "",
    firstPerson: "",
    narrative: place.extract || `${place.name} offers another perspective on the region’s landscape and cultural history.`,
    sections: [{ heading: "Place and culture", text: place.extract || `${place.name} forms part of the wider cultural and historical landscape.` }],
    sources: place.sourceUrl ? [{ title: `${place.sourceTitle} · background`, url: place.sourceUrl }] : [],
  }));

  return [...merged, ...unmatchedBank, ...supplemental];
};

export const journeyYearTokens = yearTokens;
