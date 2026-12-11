import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  buildSearchIndex,
  featureBounds,
  findFeature,
  type SearchEntry,
} from "./buildSearchIndex";
import { GeoSearchBar } from "./components/GeoSearchBar";
import { PlaceCard } from "./components/PlaceCard";
import { TrendsPage } from "./components/TrendsPage";
import { ComparisonDashboard } from "./components/ComparisonDashboard";
import { CrashDetailCard } from "./components/CrashDetailCard";
import { FilterBar } from "./components/FilterBar";
import { KoFiWidget } from "./components/KoFiWidget";
import { Legend } from "./components/Legend";
import { MapView, type GeoClickPayload, type MapFocus } from "./components/MapView";
import { ProsePage } from "./components/ProsePage";
import { SiteFooter } from "./components/SiteFooter";
import { SiteHeader, type SiteTab } from "./components/SiteHeader";
import { StatusPanel } from "./components/StatusPanel";
import { aboutContent } from "./content/about";
import { methodologyContent } from "./content/methodology";
import { siteContent } from "./content/site";
import { formatGeoName } from "./format";
import { colorForSelection } from "./geoColors";
import {
  MARYLAND_BASELINE,
  MARYLAND_STATE_GEOID,
  makeSelection,
  parseSelectionKey,
} from "./geoSelection";
import type {
  CrashPoint,
  Filters,
  GeoLevel,
  Level,
  Metadata,
  SelectedGeo,
  SummaryFeature,
} from "./types";
import { BASEMAPS, DEFAULT_BASEMAP, ZOOM, levelForZoom } from "./config";
import { fetchCrashes, fetchGeo, fetchMetadata, fetchSummary } from "./api";
import type { Scale } from "./colorScale";
import { buildFilterArgs, filterArgsKey, isDateRangeInvalid } from "./filterArgs";
import { buildSummaryCache, lookupSummary, type SummaryCache } from "./summaryCache";
import { DEFAULT_PERIOD, periodPhrase, resolvePeriod } from "./periods";
import { loadHeadline, type Headline } from "./headline";
import { decodeGeosFromUrl, getGeosParam, readFiltersFromUrl, writeUrlState } from "./urlState";

type GeoByLevel = Partial<Record<Level, GeoJSON.FeatureCollection>>;

const DEFAULT_FILTERS: Filters = {
  period: DEFAULT_PERIOD,
  dateFrom: "",
  dateTo: "",
  crashTypes: [],
  nonmotoristInvolved: false,
  factors: [],
  metric: "comprehensive_cost_per_capita",
};

const MAX_SELECTIONS = 10;
function periodPhraseCap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const DEBUG = new URLSearchParams(window.location.search).get("debug") === "1";
// Read before the first URL write replaces it.
const INITIAL_FOCUS = new URLSearchParams(window.location.search).get("focus");
const DASHBOARD_LEVELS: GeoLevel[] = ["state", "county", "place", "tract"];

export function App() {
  const [activeTab, setActiveTab] = useState<SiteTab>("map");
  const [metadata, setMetadata] = useState<Metadata | null>(null);
  const [filters, setFilters] = useState<Filters>(() => ({
    ...DEFAULT_FILTERS,
    ...readFiltersFromUrl(new URLSearchParams(window.location.search)),
  }));
  const [basemapId, setBasemapId] = useState<string>(DEFAULT_BASEMAP);
  const [geoByLevel, setGeoByLevel] = useState<GeoByLevel>({});
  const [summaryCache, setSummaryCache] = useState<SummaryCache>({});
  const [crashes, setCrashes] = useState<CrashPoint[]>([]);
  const [zoom, setZoom] = useState(7);
  const [bbox, setBbox] = useState<[number, number, number, number]>([-79.6, 37.8, -74.9, 39.8]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scale, setScale] = useState<Scale | null>(null);
  const [selections, setSelections] = useState<SelectedGeo[]>([MARYLAND_BASELINE]);
  const [pulseKey, setPulseKey] = useState<string | null>(null);
  const [selectedCrash, setSelectedCrash] = useState<CrashPoint | null>(null);
  const [headline, setHeadline] = useState<Headline | null>(null);
  /** Place shown in the summary card over the map. */
  const [cardGeo, setCardGeo] = useState<SelectedGeo | null>(null);
  const [focus, setFocus] = useState<MapFocus | null>(null);

  useEffect(() => {
    if (!metadata) return;
    let cancelled = false;
    loadHeadline(metadata)
      .then((h) => {
        if (!cancelled) setHeadline(h);
      })
      .catch(() => {
        /* Headline is decorative; the map still works without it. */
      });
    return () => {
      cancelled = true;
    };
  }, [metadata]);

  const urlSelectionsInit = useRef(false);

  useEffect(() => {
    const tabTitles: Record<SiteTab, string> = {
      map: siteContent.documentTitle,
      trends: `Trends | ${siteContent.documentTitle.split(" | ")[0]}`,
      methodology: `Methodology & Sources | ${siteContent.documentTitle.split(" | ")[0]}`,
      about: `About | ${siteContent.documentTitle.split(" | ")[0]}`,
    };
    document.title = tabTitles[activeTab];
  }, [activeTab]);

  useEffect(() => {
    if (activeTab !== "map") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, [activeTab]);

  // Presets resolve to dates against the release's data_through, so the
  // URL can carry "t=12m" and still show the newest data next month.
  const effectiveFilters = useMemo<Filters>(
    () => (metadata ? { ...filters, ...resolvePeriod(filters.period, metadata, filters) } : filters),
    [filters, metadata],
  );
  const filterArgs = useMemo(() => buildFilterArgs(effectiveFilters), [effectiveFilters]);
  const filterKey = filterArgsKey(filterArgs);
  const allTimeFilterArgs = useMemo(
    () => ({ ...filterArgs, dateFrom: undefined, dateTo: undefined }),
    [filterArgs],
  );
  const [trendsKey, setTrendsKey] = useState<string | null>(null);
  const dateRangeInvalid = isDateRangeInvalid(effectiveFilters);

  const resolveGeoName = useCallback(
    (level: string, geoid: string): string | null => {
      if (level === "state" && geoid === MARYLAND_STATE_GEOID) return "Maryland";
      const lvl = level as Level;
      const geo = geoByLevel[lvl];
      if (!geo) return null;
      const feat = geo.features.find(
        (f) => String((f.properties as { GEOID?: string })?.GEOID) === geoid,
      );
      if (!feat) return null;
      const props = feat.properties as { name?: string; NAMELSAD?: string };
      return formatGeoName(props?.name ?? props?.NAMELSAD ?? geoid);
    },
    [geoByLevel],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const meta = await fetchMetadata();
        if (cancelled) return;
        setMetadata(meta);
        const known = new Set((meta.factors ?? []).map((x) => x.id));
        setFilters((f) => ({
          ...f,
          metric: meta.metrics.some((m) => m.id === f.metric) ? f.metric : meta.default_metric,
          // Drop factors a release doesn't carry (e.g. from an old link).
          factors: f.factors.filter((id) => known.has(id)),
        }));
        const levels: Level[] = meta.levels;
        const geos = await Promise.all(levels.map((l) => fetchGeo(l).then((g) => [l, g] as const)));
        if (cancelled) return;
        const obj: GeoByLevel = {};
        for (const [l, g] of geos) obj[l] = g;
        setGeoByLevel(obj);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!geoByLevel.county || urlSelectionsInit.current) return;
    urlSelectionsInit.current = true;
    setSelections(decodeGeosFromUrl(getGeosParam(), resolveGeoName));
    // ?focus=county:24031 opens a place's card and flies to it.
    const parsed = INITIAL_FOCUS ? parseSelectionKey(INITIAL_FOCUS) : null;
    if (parsed && parsed.level !== "state") {
      const name = resolveGeoName(parsed.level, parsed.geoid);
      if (name) showPlace(makeSelection(parsed.level, parsed.geoid, name), true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geoByLevel.county, resolveGeoName]);

  const summaryReqId = useRef(0);
  useEffect(() => {
    if (!metadata) return;
    const metricDefForFetch = metadata.metrics.find((m) => m.id === filters.metric);
    if (!metricDefForFetch) return;

    const myId = ++summaryReqId.current;
    (async () => {
      try {
        setLoading(true);
        const responses = await Promise.all(
          DASHBOARD_LEVELS.map((level) =>
            fetchSummary(level, filters.metric, filterArgs),
          ),
        );
        if (myId !== summaryReqId.current) return;
        setSummaryCache(buildSummaryCache(responses, metricDefForFetch));
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (myId === summaryReqId.current) setLoading(false);
      }
    })();
  }, [metadata, filters.metric, filterKey]);

  const crashReqId = useRef(0);
  useEffect(() => {
    if (!metadata || activeTab !== "map") return;
    if (zoom < ZOOM.crashesMin) {
      setCrashes([]);
      return;
    }
    const myId = ++crashReqId.current;
    const t = window.setTimeout(async () => {
      try {
        setLoading(true);
        const [west, south, east, north] = bbox;
        const resp = await fetchCrashes({ west, south, east, north }, filterArgs, 50_000);
        if (myId !== crashReqId.current) return;
        setCrashes(resp.points);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (myId === crashReqId.current) setLoading(false);
      }
    }, 250);
    return () => window.clearTimeout(t);
  }, [zoom, bbox, filterKey, metadata, activeTab]);

  useEffect(() => {
    if (activeTab === "map") writeUrlState(selections, filters, cardGeo?.key ?? null);
  }, [selections, filters, activeTab, cardGeo]);

  const onViewStateChange = useCallback(
    (s: { zoom: number; bbox: [number, number, number, number] }) => {
      setZoom(s.zoom);
      setBbox(s.bbox);
    },
    [],
  );

  const basemapUrl = useMemo(
    () => BASEMAPS.find((b) => b.id === basemapId)?.url ?? BASEMAPS[0].url,
    [basemapId],
  );

  const metricDef = useMemo(
    () => metadata?.metrics.find((m) => m.id === filters.metric),
    [metadata, filters.metric],
  );

  const activeLevel: Level = levelForZoom(zoom);
  const activeFeatureCount = summaryCache[activeLevel]?.size ?? 0;
  const crashesVisible = zoom >= ZOOM.crashesMin;

  const searchIndex = useMemo(() => buildSearchIndex(geoByLevel), [geoByLevel]);
  const mapSearchIndex = useMemo(
    () => buildSearchIndex(geoByLevel, ["county", "place", "tract"]),
    [geoByLevel],
  );

  const selectionColors = useMemo(() => {
    const map = new Map<string, [number, number, number]>();
    let otherIdx = 0;
    for (const sel of selections) {
      const isBaseline = sel.level === "state" && sel.geoid === MARYLAND_STATE_GEOID;
      map.set(
        sel.key,
        colorForSelection(isBaseline, isBaseline ? 0 : otherIdx++),
      );
    }
    return map;
  }, [selections]);

  const selectedKeys = useMemo(() => new Set(selections.map((s) => s.key)), [selections]);

  const scrollToDashboard = useCallback(() => {
    requestAnimationFrame(() => {
      document
        .getElementById("comparison-dashboard")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }, []);

  /** Open the summary card for a place; optionally fly the map to it. */
  const showPlace = useCallback(
    (sel: SelectedGeo, fly: boolean) => {
      // Tract names repeat across counties, so the card names the county too.
      let name = sel.name;
      if (sel.level === "tract") {
        const county = resolveGeoName("county", sel.geoid.slice(0, 5));
        if (county && !name.includes(county)) name = `${name}, ${county}`;
      }
      setCardGeo({ ...sel, name });
      setSelectedCrash(null);
      if (!fly || sel.level === "state") return;
      const feat = findFeature(geoByLevel, sel.level, sel.geoid);
      const bounds = feat ? featureBounds(feat) : null;
      if (bounds) {
        setFocus({ key: sel.key, level: sel.level, bounds, nonce: Date.now() });
      }
    },
    [geoByLevel, resolveGeoName],
  );

  const addSelection = useCallback(
    (sel: SelectedGeo, scroll = true) => {
      let added = false;
      setSelections((prev) => {
        if (prev.some((s) => s.key === sel.key)) return prev;
        if (prev.length >= MAX_SELECTIONS) return prev;
        added = true;
        return [...prev, sel];
      });
      if (added) {
        setPulseKey(sel.key);
        window.setTimeout(() => setPulseKey(null), 1200);
      }
      setSelectedCrash(null);
      if (scroll) scrollToDashboard();
    },
    [scrollToDashboard],
  );

  // A map click still adds the place to the comparison (as before), and also
  // opens its summary card. It no longer scrolls away from the map.
  const handleGeoClick = useCallback(
    (payload: GeoClickPayload) => {
      const sel = makeSelection(payload.level, payload.geoid, payload.name);
      addSelection(sel, false);
      showPlace(sel, false);
    },
    [addSelection, showPlace],
  );

  const handleMapSearch = useCallback(
    (entry: SearchEntry) => {
      showPlace(makeSelection(entry.level, entry.geoid, entry.name), true);
    },
    [showPlace],
  );

  const handleSearchAdd = useCallback(
    (entry: SearchEntry) => {
      addSelection(makeSelection(entry.level, entry.geoid, entry.name));
    },
    [addSelection],
  );

  const handleRemoveSelection = useCallback((key: string) => {
    setSelections((prev) => {
      const next = prev.filter((s) => s.key !== key);
      return next.length > 0 ? next : [MARYLAND_BASELINE];
    });
  }, []);

  const summaryByLevelForMap = useMemo(() => {
    const out: Partial<Record<Level, Map<string, SummaryFeature>>> = {};
    for (const level of ["county", "place", "tract"] as Level[]) {
      if (summaryCache[level]) out[level] = summaryCache[level];
    }
    return out;
  }, [summaryCache]);

  return (
    <div className={`site${activeTab === "map" ? " site--map" : ""}`}>
      <SiteHeader
        activeTab={activeTab}
        onTabChange={setActiveTab}
        showHero={activeTab === "map"}
        headline={headline}
      />

      {activeTab === "map" && (
        <>
          {metadata && (
            <FilterBar
              metadata={metadata}
              filters={filters}
              basemapId={basemapId}
              dateRangeInvalid={dateRangeInvalid}
              onFiltersChange={setFilters}
              onBasemapChange={setBasemapId}
            />
          )}

          <section className="map-section" aria-label="Interactive map">
            <MapView
              basemapStyleUrl={basemapUrl}
              geoByLevel={geoByLevel}
              summaryByLevel={summaryByLevelForMap}
              crashes={crashes}
              metricDef={metricDef}
              selectedKeys={selectedKeys}
              selectionColors={selectionColors}
              onViewStateChange={onViewStateChange}
              onScaleChange={setScale}
              onGeoClick={handleGeoClick}
              onCrashClick={setSelectedCrash}
              focus={focus}
            />

            <div className="map-search">
              <GeoSearchBar
                index={mapSearchIndex}
                selectedKeys={selectedKeys}
                onSelect={handleMapSearch}
                inputId="map-search-input"
                placeholder="Find a county, city or neighborhood…"
                disableSelected={false}
              />
            </div>

            {cardGeo && metadata && (
              <PlaceCard
                geo={cardGeo}
                summary={lookupSummary(summaryCache, cardGeo.level, cardGeo.geoid)}
                maryland={lookupSummary(summaryCache, "state", MARYLAND_STATE_GEOID)}
                metrics={metadata.metrics}
                periodPhrase={periodPhrase(filters.period, metadata, effectiveFilters)}
                inComparison={selectedKeys.has(cardGeo.key)}
                filtered={
                  filters.crashTypes.length > 0 ||
                  filters.nonmotoristInvolved ||
                  filters.factors.length > 0
                }
                onAddToComparison={() => addSelection(cardGeo, false)}
                onShowComparison={scrollToDashboard}
                onShowTrends={() => {
                  addSelection(cardGeo, false);
                  setTrendsKey(cardGeo.key);
                  setActiveTab("trends");
                }}
                onClose={() => setCardGeo(null)}
              />
            )}

            {DEBUG ? (
              <StatusPanel
                zoom={zoom}
                level={activeLevel}
                summaryFeatureCount={activeFeatureCount}
                crashesVisible={crashesVisible}
                crashCount={crashes.length}
                loading={loading}
              />
            ) : (
              <div className="map-hint" aria-live="polite">
                {loading
                  ? "Loading…"
                  : crashesVisible
                    ? `${crashes.length.toLocaleString()} crashes in view · click one for details`
                    : "Click a place for a summary · zoom in to see individual crashes"}
              </div>
            )}

            <Legend metric={metricDef} scale={scale} showCrashLegend={crashesVisible} />

            {error && <div className="error-banner">{error}</div>}
          </section>

          {selectedCrash && (
            <div className="crash-detail-wrap">
              <CrashDetailCard
                crash={selectedCrash}
                metric={metricDef}
                onClose={() => setSelectedCrash(null)}
              />
            </div>
          )}

          {metadata && (
            <ComparisonDashboard
              selections={selections}
              summaryCache={summaryCache}
              metrics={metadata.metrics}
              selectionColors={selectionColors}
              pulseKey={pulseKey}
              searchIndex={searchIndex}
              onRemove={handleRemoveSelection}
              onAdd={handleSearchAdd}
            />
          )}
        </>
      )}

      {activeTab === "trends" && metadata && (
        <TrendsPage
          key={trendsKey ?? "default"}
          metadata={metadata}
          selections={selections}
          periodFilters={filterArgs}
          allTimeFilters={allTimeFilterArgs}
          periodLabel={periodPhraseCap(periodPhrase(filters.period, metadata, effectiveFilters))}
          initialKey={trendsKey}
        />
      )}

      {activeTab === "methodology" && (
        <main className="site-main">
          <ProsePage
            title={methodologyContent.pageTitle}
            intro={methodologyContent.intro}
            sections={methodologyContent.sections}
          />
        </main>
      )}

      {activeTab === "about" && (
        <main className="site-main">
          <ProsePage
            title={aboutContent.pageTitle}
            intro={aboutContent.intro}
            sections={aboutContent.sections}
          />
        </main>
      )}

      <SiteFooter />
      <KoFiWidget />
    </div>
  );
}
