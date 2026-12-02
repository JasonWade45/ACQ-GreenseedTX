import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  ArrowUpRight,
  Calculator,
  FileSpreadsheet,
  Gauge,
  RefreshCw,
  Sparkles,
  Upload,
  Wand2,
} from "lucide-react";
import {
  Badge,
  Button,
  ErrorState,
  Field,
  Loading,
  Notice,
  PageHeader,
  Panel,
  useAction,
  useData,
} from "../components";
import { post } from "../api";
import {
  MARKET_MODES,
  SELLER_PLAYBOOK,
  autoCalculateArvAndRehabFromInputs,
  calculateDealMath,
  dealScore,
  formatUSD,
  offerLadder,
  sellerNetSheet,
} from "../lib/dealMath";
import type {
  AutoEstimate,
  MarketModeKey,
  SellerTypeKey,
} from "../lib/dealMath";

type SheetStatus = {
  configured: boolean;
  sheet_id: string;
  pipeline_tab: string;
  analysis_tab: string;
  webhook_configured: boolean;
  url: string | null;
};

type SheetSummary = {
  leads: number;
  with_asking_price: number;
  average_asking_price: number | null;
  total_asking_price: number | null;
  urgent_sellers: number;
};

type SheetPipeline = {
  tab: string;
  header_row: number;
  headers: string[];
  leads: Record<string, string>[];
  summary: SheetSummary;
  fetched_at: string;
};

type PushResult = { pushed: boolean; mao: number; address: string };

type ImportResult = { batch_id: number; rows: number; review_url: string; repeated_file: boolean };

type LeadProperty = {
  street_address: string | null;
  city: string | null;
  state: string | null;
  zip_code: string | null;
  asking_price: number | null;
  estimated_value: number | null;
  repair_estimate: number | null;
  square_feet: number | null;
  bedrooms: number | null;
  bathrooms: number | null;
  year_built: number | null;
};

type LeadRow = {
  id: number;
  full_name: string | null;
  primary_phone: string | null;
  stage_code: string | null;
  county: string | null;
  heat: number | null;
  properties: LeadProperty[];
};

type LeadList = { items: LeadRow[]; total: number };

const sheetTitle = (lead: Record<string, string>) =>
  lead["Property street address"] || lead["Full name"] || "Unnamed row";

const sellerLine = (lead: Record<string, string>) =>
  [lead["Full name"], lead["Phone number"]].filter(Boolean).join(" · ");

const firstProperty = (lead: LeadRow): LeadProperty | null =>
  lead.properties.find((prop) => prop.street_address) ?? lead.properties[0] ?? null;

const propertyTitle = (lead: LeadRow) => {
  const prop = firstProperty(lead);
  const street = prop?.street_address;
  if (!street) return lead.full_name || "No property address";
  return [street, prop?.city, prop?.state].filter(Boolean).join(", ");
};

const propertyLine = (lead: LeadRow) => {
  const prop = firstProperty(lead);
  if (!prop) return "";
  return [prop.city, prop.state, prop.zip_code].filter(Boolean).join(" ");
};

const propertyAddress = (lead: LeadRow) => {
  const prop = firstProperty(lead);
  if (!prop) return "";
  const line = [prop.street_address, prop.city, prop.state].filter(Boolean).join(", ");
  return [line, prop.zip_code].filter(Boolean).join(" ");
};

const leadMeta = (lead: LeadRow) =>
  [lead.full_name, lead.primary_phone].filter(Boolean).join(" · ") ||
  (lead.stage_code || "").replace(/_/g, " ");

// Only facts the workspace already holds, so the estimator reads a real living area
// instead of a default. Nothing is invented here.
const propertyFacts = (prop: LeadProperty | null) => {
  if (!prop) return "";
  const parts: string[] = [];
  if (prop.square_feet) parts.push(`${Math.round(prop.square_feet).toLocaleString("en-US")} sqft`);
  if (prop.bedrooms) parts.push(`${prop.bedrooms} bed`);
  if (prop.bathrooms) parts.push(`${prop.bathrooms} bath`);
  if (prop.year_built) parts.push(`built ${prop.year_built}`);
  return parts.length ? `${parts.join(", ")}.` : "";
};

const marketForState = (state: string | null): MarketModeKey => {
  const code = (state || "").trim().toUpperCase();
  if (code === "GA") return "atlanta_ga";
  if (code === "TX") return "tarrant_tx";
  if (code === "FL") return "south_fl";
  return "national";
};

function Cell({ label, value, note, locked = false }: {
  label: string;
  value: string;
  note?: string;
  locked?: boolean;
}) {
  return (
    <div className={`analyzer-cell${locked ? " locked" : ""}`}>
      <span>{label}</span>
      <strong>{value}</strong>
      {note && <small>{note}</small>}
    </div>
  );
}

export default function DealAnalyzerPage() {
  const status = useData<SheetStatus>("sheet-status", "/sheets/status");
  const pipeline = useData<SheetPipeline>(
    "sheet-pipeline",
    "/sheets/pipeline",
    !!status.data?.configured,
  );
  const leads = useData<LeadList>(
    "deal-analyzer-leads",
    "/leads?page_size=200&sort=updated_at&direction=desc",
  );
  const action = useAction();

  const [params] = useSearchParams();
  const [leadId, setLeadId] = useState<number | null>(null);
  const [leadSearch, setLeadSearch] = useState("");
  const [selected, setSelected] = useState("");
  const [address, setAddress] = useState("");
  const [asking, setAsking] = useState("");
  const [arv, setArv] = useState("");
  const [repairs, setRepairs] = useState("");
  const [fee, setFee] = useState("15000");
  const [rule, setRule] = useState("70");
  const [cushion, setCushion] = useState("9");
  const [conversation, setConversation] = useState("");
  const [marketMode, setMarketMode] = useState<MarketModeKey>("national");
  const [sellerType, setSellerType] = useState<SellerTypeKey>("distressed");
  const [auto, setAuto] = useState<AutoEstimate | null>(null);
  const [pushed, setPushed] = useState<PushResult | null>(null);
  const [imported, setImported] = useState<ImportResult | null>(null);

  const math = useMemo(
    () =>
      calculateDealMath({
        arvInput: arv,
        repairsInput: repairs,
        askingInput: asking,
        assignmentFeeInput: fee,
        maoPercentInput: rule,
        cushionPercentInput: cushion,
      }),
    [arv, repairs, asking, fee, rule, cushion],
  );

  const score = dealScore(math, /asap|immediate|urgent|behind|foreclos|probate|must sell/i.test(conversation));
  const playbook = SELLER_PLAYBOOK[sellerType];
  const ladder = offerLadder(math);
  const net = useMemo(() => {
    if (!math.isComplete || !math.mao) return null;
    const listing = math.arv ?? 0;
    return sellerNetSheet({
      price: listing,
      cashOffer: math.mao,
      repairs: math.repairs ?? 0,
    });
  }, [math]);

  const visibleLeads = useMemo(() => {
    const items = leads.data?.items ?? [];
    const term = leadSearch.trim().toLowerCase();
    if (!term) return items;
    return items.filter((lead) =>
      `${lead.full_name ?? ""} ${lead.primary_phone ?? ""} ${propertyTitle(lead)} ${lead.county ?? ""}`
        .toLowerCase()
        .includes(term),
    );
  }, [leads.data, leadSearch]);

  const selectedLead = useMemo(
    () => leads.data?.items.find((lead) => lead.id === leadId) ?? null,
    [leads.data, leadId],
  );

  function applyLead(lead: LeadRow) {
    const prop = firstProperty(lead);
    setLeadId(lead.id);
    setAddress(propertyAddress(lead));
    setAsking(prop?.asking_price ? String(Math.round(prop.asking_price)) : "");
    setArv(prop?.estimated_value ? String(Math.round(prop.estimated_value)) : "");
    setRepairs(prop?.repair_estimate ? String(Math.round(prop.repair_estimate)) : "");
    setMarketMode(marketForState(prop?.state ?? null));
    setConversation(propertyFacts(prop));
    setAuto(null);
    setPushed(null);
  }

  function loadFromLead(value: string) {
    const lead = leads.data?.items.find((item) => String(item.id) === value);
    if (lead) applyLead(lead);
    else setLeadId(null);
  }

  // A link from a seller profile (/deal-analyzer?lead=12) opens that property here.
  const requestedLead = params.get("lead");
  useEffect(() => {
    if (!requestedLead || leadId !== null || !leads.data) return;
    const lead = leads.data.items.find((item) => String(item.id) === requestedLead);
    if (lead) applyLead(lead);
  }, [requestedLead, leadId, leads.data]);

  function loadLead(id: string) {
    setSelected(id);
    const lead = pipeline.data?.leads.find((_, index) => String(index) === id);
    if (!lead) return;
    setAddress(lead["Property street address"] || "");
    setAsking(lead["Asking price"] || "");
    setConversation(lead["Notes"] || "");
    setAuto(null);
    setPushed(null);
  }

  function autoFill() {
    const estimate = autoCalculateArvAndRehabFromInputs({
      address,
      conversation,
      marketMode,
      askingInput: asking,
    });
    setAuto(estimate);
    setArv(String(estimate.estimatedArv));
    setRepairs(String(estimate.estimatedRepairs));
    if (!asking && estimate.inferredAsking) setAsking(String(estimate.inferredAsking));
  }

  async function saveToSheet() {
    if (!math.isComplete) return;
    const result = await action.run(
      () =>
        post<PushResult>("/sheets/underwriting/push", {
          address,
          arv: math.arv,
          repairs: math.repairs,
          asking: math.asking,
          assignment_fee: math.fee,
          mao_percent: math.maoPct,
          cushion_percent: math.cushionPct,
          notes: conversation.slice(0, 4000),
        }),
      "Deal written to the sheet",
    );
    if (result) setPushed(result);
  }

  async function importSheet() {
    const result = await action.run(
      () =>
        post<ImportResult>("/sheets/pipeline/import", {
          tab: pipeline.data?.tab || status.data?.pipeline_tab,
        }),
      "Sheet read into a review batch",
    );
    if (result) setImported(result);
  }

  if (status.isPending) return <Loading />;
  if (status.isError)
    return <ErrorState error={status.error} retry={() => status.refetch()} />;
  const sheet = status.data!;

  return (
    <>
      <PageHeader
        eyebrow="DEAL ANALYZER"
        title="Underwrite a seller in one screen"
        description="Pick a seller already in the workspace, or a row from the pipeline sheet, and underwrite it here: deterministic ARV, rehab and maximum allowable offer from the seller's own words."
        actions={
          <>
            <Button
              variant="secondary"
              busy={pipeline.isFetching}
              onClick={() => pipeline.refetch()}
              disabled={!sheet.configured}
            >
              <RefreshCw size={16} /> Read sheet
            </Button>
            <Button
              variant="secondary"
              busy={action.busy}
              onClick={saveToSheet}
              disabled={!math.isComplete || !sheet.webhook_configured}
            >
              <FileSpreadsheet size={16} /> Write to sheet
            </Button>
          </>
        }
      />

      <Panel
        title="1. Your properties"
        subtitle="Choose the seller you want to analyze; the address, asking price and any recorded numbers fill the calculator."
        action={
          <div className="row wrap">
            {leads.data && <Badge tone="neutral">{leads.data.total} leads</Badge>}
            {selectedLead && (
              <Link className="text-link" to={`/leads/${selectedLead.id}`}>
                Open seller profile <ArrowUpRight size={13} />
              </Link>
            )}
          </div>
        }
      >
        {leads.isPending ? (
          <Loading />
        ) : leads.isError ? (
          <div className="panel-body">
            <Notice tone="warning">
              Your leads could not be loaded. Reload the page and try again.
            </Notice>
          </div>
        ) : leads.data.items.length === 0 ? (
          <div className="panel-body">
            <Notice>
              No properties yet. Import a CSV in Import Center, or read the pipeline
              sheet below and import the rows you want to work.
            </Notice>
          </div>
        ) : (
          <div className="panel-body">
            <Field label="Find a seller" hint="Seller name, property address, phone or county.">
              <input
                value={leadSearch}
                onChange={(e) => setLeadSearch(e.target.value)}
                placeholder="Alston, 101 Bear Dr, 404…"
              />
            </Field>
            <Field label="Property to analyze">
              <select
                value={selectedLead ? String(selectedLead.id) : ""}
                onChange={(e) => loadFromLead(e.target.value)}
              >
                <option value="">Choose a property…</option>
                {visibleLeads.map((lead) => (
                  <option key={lead.id} value={lead.id}>
                    {propertyTitle(lead)} — {leadMeta(lead)}
                  </option>
                ))}
              </select>
            </Field>
            {selectedLead && (
              <p className="panel-footnote">
                {selectedLead.full_name || "Unnamed seller"}
                {propertyLine(selectedLead) ? ` · ${propertyLine(selectedLead)}` : ""}
                {selectedLead.heat !== null && selectedLead.heat !== undefined
                  ? ` · heat ${selectedLead.heat}`
                  : ""}
                {selectedLead.county ? ` · ${selectedLead.county} County` : ""}
              </p>
            )}
            {!selectedLead && visibleLeads.length === 0 && (
              <Notice tone="warning">No seller matches “{leadSearch}”.</Notice>
            )}
          </div>
        )}
      </Panel>

      {!sheet.configured && (
        <Notice tone="warning">
          No pipeline sheet is connected yet. Put
          <code> GOOGLE_SHEET_ID=https://docs.google.com/spreadsheets/d/… </code>
          in the data folder&rsquo;s <code>.env</code>, share the sheet as
          &ldquo;anyone with the link can view&rdquo;, then reload. Writing back also
          needs <code>GOOGLE_SHEET_WEBHOOK_URL</code> (an Apps Script web app), because
          Google Sheets cannot be written without credentials.
        </Notice>
      )}

      {sheet.configured && (
        <Panel
          title="2. The pipeline sheet"
          subtitle={`Tab “${pipeline.data?.tab || sheet.pipeline_tab}” · read live through Google's CSV export`}
          action={
            <div className="row wrap">
              {sheet.url && (
                <a className="text-link" href={sheet.url} target="_blank" rel="noreferrer">
                  Open sheet <ArrowUpRight size={13} />
                </a>
              )}
              <Button busy={action.busy} onClick={importSheet}>
                <Upload size={15} /> Import as review batch
              </Button>
            </div>
          }
        >
          {pipeline.isPending ? (
            <Loading />
          ) : pipeline.isError ? (
            <div className="panel-body">
              <Notice tone="warning">
                The sheet could not be read. Share it as &ldquo;anyone with the link can
                view&rdquo; and try again.
              </Notice>
            </div>
          ) : (
            <>
              <div className="analyzer-strip">
                <Cell label="Seller rows" value={String(pipeline.data.summary.leads)} />
                <Cell
                  label="Average asking"
                  value={formatUSD(pipeline.data.summary.average_asking_price)}
                  note={`${pipeline.data.summary.with_asking_price} rows carry a price`}
                />
                <Cell
                  label="Total asking"
                  value={formatUSD(pipeline.data.summary.total_asking_price)}
                  note="Computed from the rows, not the banner"
                />
                <Cell
                  label="Urgent sellers"
                  value={String(pipeline.data.summary.urgent_sellers)}
                  note="Immediate / under 30 days"
                />
              </div>
              <div className="panel-body">
                <Field label="Load a seller from the sheet" hint="Address, asking price and notes fill in below.">
                  <select value={selected} onChange={(e) => loadLead(e.target.value)}>
                    <option value="">Choose a row…</option>
                    {pipeline.data.leads.map((lead, index) => (
                      <option key={index} value={index}>
                        {sheetTitle(lead)} — {sellerLine(lead)}
                      </option>
                    ))}
                  </select>
                </Field>
                {imported && (
                  <Notice>
                    {imported.rows} rows are waiting in a review batch.
                    {imported.repeated_file && " This exact sheet was imported before."}{" "}
                    <Link className="text-link" to={imported.review_url}>
                      Review the batch
                    </Link>
                  </Notice>
                )}
              </div>
            </>
          )}
        </Panel>
      )}

      <Panel
        title="3. Deal inputs"
        subtitle="Type the numbers, or paste what the seller said and let the engine estimate."
        action={
          <Button variant="secondary" onClick={autoFill}>
            <Wand2 size={15} /> Auto ARV + rehab
          </Button>
        }
      >
        <div className="analyzer-inputs">
          <Field label="Property address">
            <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="1263 Gus Thornhill Jr Dr, Atlanta, GA" />
          </Field>
          <Field label="Seller asking price">
            <input value={asking} onChange={(e) => setAsking(e.target.value)} placeholder="150000" inputMode="numeric" />
          </Field>
          <Field label="After repair value (ARV)">
            <input value={arv} onChange={(e) => setArv(e.target.value)} placeholder="265000" inputMode="numeric" />
          </Field>
          <Field label="Repairs">
            <input value={repairs} onChange={(e) => setRepairs(e.target.value)} placeholder="45000" inputMode="numeric" />
          </Field>
          <Field label="Assignment fee">
            <input value={fee} onChange={(e) => setFee(e.target.value)} inputMode="numeric" />
          </Field>
          <Field label="Rule %">
            <input value={rule} onChange={(e) => setRule(e.target.value)} inputMode="numeric" />
          </Field>
          <Field label="Cushion %">
            <input value={cushion} onChange={(e) => setCushion(e.target.value)} inputMode="numeric" />
          </Field>
          <Field label="Market mode">
            <select
              value={marketMode}
              onChange={(e) => setMarketMode(e.target.value as MarketModeKey)}
            >
              {Object.values(MARKET_MODES).map((mode) => (
                <option key={mode.id} value={mode.id}>
                  {mode.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Seller type">
            <select
              value={sellerType}
              onChange={(e) => setSellerType(e.target.value as SellerTypeKey)}
            >
              {Object.values(SELLER_PLAYBOOK).map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="panel-body">
          <Field
            label="What the seller said"
            hint="Price mentions, roof or HVAC age, kitchen, foundation, plumbing, cleanout, pool and sqft are read from here."
          >
            <textarea
              rows={5}
              value={conversation}
              onChange={(e) => setConversation(e.target.value)}
              placeholder="Mom passed away 4 months ago, roof is 6 years old, kitchen is original, wants 150k…"
            />
          </Field>
          {auto && (
            <p className="panel-footnote">
              Estimated from {auto.inferredSqft.toLocaleString()} sqft at $
              {auto.pricePerSqft}/sqft. ARV {formatUSD(auto.estimatedArv)}, repairs{" "}
              {formatUSD(auto.estimatedRepairs)} across {auto.detectedItems.length} line
              items.
            </p>
          )}
        </div>
      </Panel>

      <Panel
        title="4. The offer range"
        subtitle="One calculation, no model drift. Opening → target → walk-away."
        action={
          math.isComplete ? (
            <Badge tone={math.isAskingBelowMao ? "green" : (math.askingMinusMao ?? 0) <= 15000 ? "amber" : "red"}>
              {math.isAskingBelowMao
                ? "Asking is inside the MAO"
                : `Asking is ${formatUSD(math.askingMinusMao)} above MAO`}
            </Badge>
          ) : (
            <Badge tone="neutral">Enter ARV and repairs</Badge>
          )
        }
      >
        <div className="analyzer-strip">
          <Cell label="ARV" value={formatUSD(math.arv)} />
          <Cell label="Repairs" value={formatUSD(math.repairs)} />
          <Cell
            label="MAO"
            value={formatUSD(math.mao, "Not yet")}
            note={`ARV × ${math.maoPct}% − repairs − ${formatUSD(math.fee)}`}
            locked
          />
          <Cell
            label="Spread at asking"
            value={formatUSD(math.spreadAtAsking)}
            note="70% rule buyer price less asking"
          />
        </div>
        <div className="panel-body">
          <div className="analyzer-ladder">
            {ladder.map((step) => (
              <div key={step.label}>
                <span>{step.label}</span>
                <strong>{formatUSD(step.value)}</strong>
                <small>{step.note}</small>
              </div>
            ))}
          </div>
        </div>
      </Panel>

      {auto && (
        <Panel title="5. Rehab breakdown" subtitle="Detected from the conversation, then editable above.">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Scope</th>
                  <th>Estimate</th>
                </tr>
              </thead>
              <tbody>
                {auto.detectedItems.map((item) => (
                  <tr key={item.item}>
                    <td>{item.item}</td>
                    <td>{item.cost ? formatUSD(item.cost) : "Included"}</td>
                  </tr>
                ))}
                <tr>
                  <td>
                    <strong>Total</strong>
                  </td>
                  <td>
                    <strong>{formatUSD(auto.estimatedRepairs)}</strong>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      <div className="analyzer-two">
        <Panel title="6. Seller net: listing vs cash" subtitle="The comparison that moves a retail-minded seller.">
          {net ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Line</th>
                    <th>List on market</th>
                    <th>Cash offer</th>
                  </tr>
                </thead>
                <tbody>
                  {net.rows.map((row) => (
                    <tr key={row.label}>
                      <td>{row.label}</td>
                      <td>{formatUSD(row.listing)}</td>
                      <td>{formatUSD(row.cash)}</td>
                    </tr>
                  ))}
                  <tr>
                    <td>
                      <strong>Net to seller</strong>
                    </td>
                    <td>
                      <strong>{formatUSD(net.listing)}</strong>
                    </td>
                    <td>
                      <strong>{formatUSD(net.cash)}</strong>
                    </td>
                  </tr>
                </tbody>
              </table>
              <p className="panel-footnote">
                The cash path costs {formatUSD(net.difference)} more on paper and no
                showings, no repair credits, no commission.
              </p>
            </div>
          ) : (
            <p className="muted">Enter ARV and repairs to see the net sheet.</p>
          )}
        </Panel>

        <Panel title="7. How to run this seller" subtitle={playbook.label}>
          <div className="panel-body stack">
            <div className="analyzer-score">
              <Gauge size={18} />
              <div>
                <span>Deal score</span>
                <strong>{score}/100</strong>
              </div>
            </div>
            <div>
              <div className="mini-label">Tone</div>
              <p>{playbook.tone}</p>
            </div>
            <div>
              <div className="mini-label">Lead terms that win</div>
              <p>{playbook.leadTerms}</p>
            </div>
            <div>
              <div className="mini-label">The objection coming</div>
              <p>{playbook.mainObjection}</p>
            </div>
            <div>
              <div className="mini-label">Angle</div>
              <p>{playbook.scriptAngle}</p>
            </div>
            <div>
              <div className="mini-label">Market</div>
              <p>
                {MARKET_MODES[marketMode].closingDays} ·{" "}
                {MARKET_MODES[marketMode].assignmentNorm}
              </p>
              <p className="muted">{MARKET_MODES[marketMode].taxNote}</p>
            </div>
          </div>
        </Panel>
      </div>

      {pushed && (
        <Notice>
          Wrote {pushed.address} to the sheet at {formatUSD(pushed.mao)} MAO.
        </Notice>
      )}
      {action.error && <Notice tone="warning">{action.error}</Notice>}

      <Panel title="8. What this merge keeps" subtitle="Deal Analyzer v2.5 layered onto this workspace.">
        <div className="panel-body">
          <div className="analyzer-notes">
            <div>
              <Calculator size={16} />
              <p>
                <strong>Deterministic math.</strong> MAO, opening and walk-away are pure
                functions; nothing here asks a model to add.
              </p>
            </div>
            <div>
              <Sparkles size={16} />
              <p>
                <strong>Auto ARV and rehab.</strong> Roof, HVAC, kitchen, foundation,
                plumbing, cleanout and pool are read from the seller&rsquo;s own words.
              </p>
            </div>
            <div>
              <FileSpreadsheet size={16} />
              <p>
                <strong>One pipeline.</strong> The sheet is read into a reviewed import
                batch, so nothing lands in a lead without approval.
              </p>
            </div>
          </div>
        </div>
      </Panel>
    </>
  );
}
