import { useState } from "react";
import { siteContent } from "../content/site";
import { ProseText } from "./ProseText";
import type { Headline } from "../headline";

export type SiteTab = "map" | "trends" | "methodology" | "about";

interface Props {
  activeTab: SiteTab;
  onTabChange: (tab: SiteTab) => void;
  showHero: boolean;
  /** Live numbers from the current release; null while loading. */
  headline: Headline | null;
}

export function SiteHeader({ activeTab, onTabChange, showHero, headline }: Props) {
  const { nav, hero } = siteContent;
  const stats = headline?.stats ?? hero.loadingStats;
  const [expanded, setExpanded] = useState(false);

  const tabs: Array<{ id: SiteTab; label: string }> = [
    { id: "map", label: nav.map },
    { id: "trends", label: nav.trends },
    { id: "methodology", label: nav.methodology },
    { id: "about", label: nav.about },
  ];

  return (
    <header className="site-header">
      <div className="site-nav">
        <div className="site-nav-inner">
          <button
            type="button"
            className="site-brand"
            onClick={() => onTabChange("map")}
          >
            {siteContent.documentTitle}
          </button>
          <nav className="site-tabs" aria-label="Main">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`site-tab${activeTab === tab.id ? " is-active" : ""}`}
                aria-current={activeTab === tab.id ? "page" : undefined}
                onClick={() => onTabChange(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </nav>
        </div>
      </div>

      {showHero && (
        <div className={`hero${expanded ? " is-expanded" : ""}`}>
          <div className="hero-inner">
            <div className="hero-copy">
              <h1 className="hero-title">{hero.title}</h1>
              {hero.intro.map((paragraph, i) => (
                <p key={i} className="hero-intro">
                  <ProseText text={paragraph} />
                  {i === 0 && hero.intro.length > 1 && (
                    <>
                      {" "}
                      <button type="button" className="hero-more" onClick={() => setExpanded(true)}>
                        Read more
                      </button>
                    </>
                  )}
                </p>
              ))}
            </div>
            <aside className="hero-stats" aria-label="Maryland crash cost highlights">
              {stats.map((stat) => (
                <div key={stat.label} className="hero-stat">
                  <span className="hero-stat-label">{stat.label}</span>
                  <span className="hero-stat-value">{stat.value}</span>
                  {stat.note && <span className="hero-stat-note">{stat.note}</span>}
                </div>
              ))}
              {headline && <p className="hero-asof">{headline.asOf}</p>}
            </aside>
          </div>
        </div>
      )}
    </header>
  );
}
