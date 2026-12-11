/**
 * Copy for the printable one-page geography report — edit freely.
 */
export const reportContent = {
  kicker: "Crash costs report",
  printHint: "Use your browser's print dialog and choose “Save as PDF” for a file. Letter, portrait.",
  fixtureBanner: "SAMPLE DATA: this report uses synthetic test data, not real crashes.",
  provisional:
    "Police reports keep arriving for weeks after a crash, so the latest weeks are undercounted and these figures will rise.",
  methods: (usd: number) =>
    `Police-reported crashes from the Maryland State Police ACRS data, placed by their location. Costs are comprehensive costs ` +
    `(medical care, lost work, property damage, congestion and quality of life) from NHTSA's national estimates ` +
    `(DOT HS 813 403), in ${usd} dollars. Per-resident figures are per year, using American Community Survey population. ` +
    `Factors are as recorded by the reporting officer. This report always shows the same standard measures and ignores the map's filters.`,
  neighborhoodNote:
    "*Neighborhoods are Baltimore City's official Neighborhood Statistical Areas (Department of Planning, 2020 Census). " +
    "Their population is the 2020 Census count, scaled so the neighborhoods add up to the city's ACS population. " +
    "Crashes on a boundary street are counted in one neighborhood only.",
};
