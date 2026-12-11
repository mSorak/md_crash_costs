/**
 * Main site copy — edit freely. Used for the hero, navigation labels, and
 * document title.
 *
 * Hero numbers are computed live from each data release (see `headline.ts`):
 * the year so far, with the last 12 months underneath.
 */
export const siteContent = {
  documentTitle: "Maryland Crash Costs | Interactive Map",

  /** Used in index.html meta tags and social previews. Update siteUrl if the domain changes. */
  seo: {
    description:
      "Interactive map of comprehensive motor vehicle crash costs in Maryland. Explore police-reported crashes, injuries, and per-capita costs by county, community, and census tract using NHTSA unit costs and Maryland State Police data.",
    siteUrl: "https://crash-cost-md.fly.dev",
  },

  nav: {
    map: "Map",
    trends: "Trends",
    methodology: "Methodology & Sources",
    about: "About",
  },

  hero: {
    title: "What do Maryland's crashes cost?",
    intro: [
      "Marylanders experience around 300 police-reported crashes on their roadways every day. Some of the costs are obvious: deaths, damaged vehicles, emergency response, and traffic congestion. Others are less visible: higher car and health insurance premiums, increased taxes to pay for maintenance, and temporary or permanent disabilities affecting thousands of people each year. These are costs that all of us share.",
      "This map estimates the full cost of police-reported crashes, including the estimated impacts from injuries and loss of life, using [national cost estimates](https://crashstats.nhtsa.dot.gov/Api/Public/ViewPublication/813403) from NHTSA. Explore how the burden varies by county, community, and neighborhood. Filter by date and crash type, compare places in the dashboard below, zoom in to see individual crashes, and open Trends to see how costs change over time and which kinds of crashes carry them.",
    ],
    /** Placeholders shown for a moment while the live numbers load. */
    loadingStats: [
      { label: "Crash costs this year", value: "…" },
      { label: "People killed this year", value: "…" },
      { label: "Crashes reported this year", value: "…" },
    ] as Array<{ label: string; value: string; note?: string }>,
  },
};
