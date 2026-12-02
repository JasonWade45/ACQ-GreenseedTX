// ============================================================================
// DEAL ENGINE — merged from Deal Analyzer v2.5 (JasonWade45/Deal-analysis)
//
// Layer 1 is pure code: the offer is a calculation, never a model's guess.
//   MAO = ARV x rule% - repairs - assignment fee
//   Opening = MAO - cushion%, Target = MAO, Walk-away = MAO
// Layers 2 and 3 (auto ARV/rehab from the seller conversation, and the seller-type
// playbooks) are ported from the same file so the numbers here match that app.
// ============================================================================

export function parseCurrencyNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const cleaned = String(val).replace(/[^0-9.-]/g, "");
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export function hasInvalidNumberChars(val: unknown): boolean {
  if (!val || String(val).trim() === "") return false;
  return /[a-zA-Z]/.test(String(val));
}

export function formatUSD(val: number | null | undefined, fallback = "—"): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return fallback;
  const negative = val < 0;
  return `${negative ? "-" : ""}$${Math.abs(Math.round(val)).toLocaleString("en-US")}`;
}

export type DealMathInput = {
  arvInput: string;
  repairsInput: string;
  askingInput: string;
  maoPercentInput?: string;
  assignmentFeeInput?: string;
  cushionPercentInput?: string;
  testOfferInput?: string;
};

export type DealMath = {
  arv: number | null;
  repairs: number | null;
  asking: number | null;
  maoPct: number;
  fee: number;
  cushionPct: number;
  testOffer: number | null;
  isComplete: boolean;
  mao: number | null;
  opening: number | null;
  target: number | null;
  walkAway: number | null;
  spreadAtAsking: number | null;
  spreadAtTestOffer: number | null;
  askingMinusMao: number | null;
  isAskingBelowMao: boolean;
  testOfferExceedsMao: boolean;
};

export function calculateDealMath({
  arvInput,
  repairsInput,
  askingInput,
  maoPercentInput = "70",
  assignmentFeeInput = "15000",
  cushionPercentInput = "9",
  testOfferInput = "",
}: DealMathInput): DealMath {
  const arv = parseCurrencyNumber(arvInput);
  const repairs =
    repairsInput === "0" ? 0 : parseCurrencyNumber(repairsInput);
  const asking = parseCurrencyNumber(askingInput);
  const maoPct = Number(maoPercentInput) > 0 ? Number(maoPercentInput) : 70;
  const fee =
    assignmentFeeInput === "0"
      ? 0
      : (parseCurrencyNumber(assignmentFeeInput) ?? 15000);
  const cushionPct =
    Number(cushionPercentInput) >= 0 ? Number(cushionPercentInput) : 9;
  const testOffer = parseCurrencyNumber(testOfferInput);
  const isComplete = arv !== null && repairs !== null;

  if (!isComplete) {
    return {
      arv,
      repairs,
      asking,
      maoPct,
      fee,
      cushionPct,
      testOffer,
      isComplete: false,
      mao: null,
      opening: null,
      target: null,
      walkAway: null,
      spreadAtAsking: null,
      spreadAtTestOffer: null,
      askingMinusMao: null,
      isAskingBelowMao: false,
      testOfferExceedsMao: false,
    };
  }

  const buyerPrice = arv * (maoPct / 100) - repairs;
  const mao = Math.round(buyerPrice - fee);
  const opening = Math.round(mao * (1 - cushionPct / 100));

  return {
    arv,
    repairs,
    asking,
    maoPct,
    fee,
    cushionPct,
    testOffer,
    isComplete: true,
    mao,
    opening,
    target: mao,
    walkAway: mao,
    spreadAtAsking: asking !== null ? Math.round(buyerPrice - asking) : null,
    spreadAtTestOffer: testOffer !== null ? Math.round(buyerPrice - testOffer) : null,
    askingMinusMao: asking !== null ? Math.round(asking - mao) : null,
    isAskingBelowMao: asking !== null && asking <= mao,
    testOfferExceedsMao: testOffer !== null && testOffer > mao,
  };
}

// ---------------------------------------------------------------------------
// Spoken / typed price mentions: "280", "250,000", "250k"
// ---------------------------------------------------------------------------
export function extractPricesFromConversation(conversation = ""): number[] {
  const text = String(conversation || "");
  const prices: number[] = [];
  const contextual =
    /(?:asking|ask|take|wants?\s+to\s+take|wants?|need|offer|around|at|under|down\s+to|for)\s*(?:firstly\s+at\s*|around\s*|about\s*)?\$?(\d{2,3}(?:,\d{3})|\d{2,3}\s*k\b|\b[1-9]\d{2}\b)/gi;
  let match: RegExpExecArray | null;
  while ((match = contextual.exec(text)) !== null) {
    const raw = match[1].toLowerCase().replace(/,/g, "").trim();
    let value: number | null = null;
    if (raw.endsWith("k")) value = parseFloat(raw) * 1000;
    else {
      const num = Number(raw);
      if (num >= 100 && num <= 999) value = num * 1000;
      else if (num >= 35000 && num <= 5000000) value = num;
    }
    if (value && value >= 35000 && value <= 5000000) prices.push(Math.round(value));
  }
  return prices;
}

export function isSystemYoungOrGood(text = "", keyword: RegExp): boolean {
  const lower = String(text || "").toLowerCase();
  for (const sentence of lower.split(/[.;!?\n]+/)) {
    if (keyword.test(sentence)) {
      if (/\b(?:new|good|great|fine|updated|replaced|recent|only)\b/i.test(sentence))
        return true;
      const age = sentence.match(/(\d+(?:\.\d+)?)\s*(?:years?|yrs?|yo)\s*old/i);
      if (age) {
        const years = parseFloat(age[1]);
        if (years <= 12 && !/leak|bad|replace|broken|old/i.test(sentence)) return true;
      }
    }
  }
  return false;
}

export const MARKET_MODES = {
  national: {
    id: "national",
    label: "National standard",
    pricePerSqft: 195,
    closingDays: "14–21 days",
    taxNote: "1.2%–1.8% est. annual property tax",
    assignmentNorm: "$10,000–$15,000 standard fee",
  },
  tarrant_tx: {
    id: "tarrant_tx",
    label: "Tarrant County / DFW, TX",
    pricePerSqft: 195,
    closingDays: "10–14 days (Texas title company)",
    taxNote: "~2.15%–2.45% TAD rate; check foundation and slab",
    assignmentNorm: "$12,000–$20,000 DFW assignment norm",
  },
  atlanta_ga: {
    id: "atlanta_ga",
    label: "Atlanta metro, GA",
    pricePerSqft: 185,
    closingDays: "14–21 days (Georgia attorney close)",
    taxNote: "~1.0%–1.3% ad valorem; verify HOA and title",
    assignmentNorm: "$10,000–$18,000 Atlanta assignment norm",
  },
  south_fl: {
    id: "south_fl",
    label: "South Florida (Miami-Dade / Broward / PBC)",
    pricePerSqft: 245,
    closingDays: "15–25 days (lien and HOA estoppel check)",
    taxNote: "~1.8%–2.1% non-homestead reassessment; verify roof age and cast iron",
    assignmentNorm: "$15,000–$25,000 South FL assignment norm",
  },
} as const;

export type MarketModeKey = keyof typeof MARKET_MODES;

export const SELLER_PLAYBOOK = {
  distressed: {
    id: "distressed",
    label: "Distressed / behind on payments",
    tone: "Empathy first, zero judgment, calm and steady",
    leadTerms:
      "Speed (close in 10–14 days), 100% certainty, strictly as-is, flexible move-out date",
    mainObjection: "“I need more to cover everything” / “I need time to think about it”",
    scriptAngle:
      "“I’m not here to pressure you; I’m trying to see if a clean cash option solves the immediate problem.”",
  },
  inherited: {
    id: "inherited",
    label: "Inherited / probate",
    tone: "Patient, respectful, simplify the burden",
    leadTerms:
      "Zero repairs, zero cleanout (leave unwanted items behind), flexible probate timeline",
    mainObjection: "Family disagreement / waiting on the probate attorney",
    scriptAngle:
      "“You don’t have to fix anything or clean out a single box; we can work completely around the probate timeline.”",
  },
  tired_landlord: {
    id: "tired_landlord",
    label: "Tired landlord",
    tone: "Business-like, relief-focused, pragmatic",
    leadTerms:
      "Buy with tenants in place, as-is, zero further repair calls, close before the next rent cycle",
    mainObjection: "“I want top dollar / retail value”",
    scriptAngle:
      "“Compare net proceeds, eviction risk and stress — not just the headline price.”",
  },
  out_of_state: {
    id: "out_of_state",
    label: "Out-of-state / retiring owner",
    tone: "Convenience-driven, hyper-organized, frictionless",
    leadTerms:
      "Remote closing, notary or mobile signing, no travel, everything handled by title",
    mainObjection: "“I have an agent already” / “I can’t fly out to sign”",
    scriptAngle:
      "“You never have to travel; the whole file can close remotely, and you pick the date.”",
  },
  pre_foreclosure: {
    id: "pre_foreclosure",
    label: "Pre-foreclosure / lien pressure",
    tone: "Urgent but never alarming, factual and specific",
    leadTerms:
      "Fast close, payoff handled at title, arrearage cleared from proceeds, no repairs",
    mainObjection: "“I’m working with the lender on a modification”",
    scriptAngle:
      "“A cash timeline and a loan modification can run side by side; the offer is a fallback that costs you nothing.”",
  },
  retail_minded: {
    id: "retail_minded",
    label: "Retail-minded seller",
    tone: "Respectful, numbers-forward, no pitch",
    leadTerms:
      "Net-proceeds comparison, no showings, no commissions, no repair credits at inspection",
    mainObjection: "“Zillow says my house is worth more”",
    scriptAngle:
      "“Zillow is a starting estimate; the number that matters is what is left after commission, repairs and holding time.”",
  },
} as const;

export type SellerTypeKey = keyof typeof SELLER_PLAYBOOK;

export type RehabItem = { item: string; cost: number };

export type AutoEstimate = {
  estimatedArv: number;
  estimatedRepairs: number;
  inferredAsking: number | null;
  inferredSqft: number;
  pricePerSqft: number;
  detectedItems: RehabItem[];
};

export function autoCalculateArvAndRehabFromInputs({
  address = "",
  conversation = "",
  marketMode = "national",
  askingInput = "",
}: {
  address?: string;
  conversation?: string;
  marketMode?: MarketModeKey;
  askingInput?: string;
}): AutoEstimate {
  const combined = `${address} ${conversation}`;
  const lower = conversation.toLowerCase();

  const sqftMatch = combined.match(
    /(\d{1,2},\d{3}|\d{3,4})\s*(?:sq\s*ft|sqft|sf|square\s*feet|قدم)/i,
  );
  const inferredSqft = sqftMatch ? parseInt(sqftMatch[1].replace(/,/g, ""), 10) : 1600;

  const prices = extractPricesFromConversation(conversation);
  const latestAsking = prices.length ? prices[prices.length - 1] : null;
  const anchor = prices.length > 1 ? prices[0] : latestAsking;
  const askNum = latestAsking || parseCurrencyNumber(askingInput);

  const compMatches = [
    ...conversation.matchAll(
      /(?:sold|worth|zillow|comp|valued|arv)[^$\d]{0,25}\$?(\d{3},?\d{3})/gi,
    ),
  ];
  const debtMatch = conversation.match(
    /(?:owe|balance|payoff|mortgage)[^$\d]{0,25}\$?(\d{2,3},?\d{3})/i,
  );
  const debt = debtMatch ? parseCurrencyNumber(debtMatch[1]) : null;

  let pricePerSqft: number = MARKET_MODES[marketMode].pricePerSqft;
  if (/miami|fort lauderdale|hollywood|boca|palm beach|\bfl\b|florida/i.test(address))
    pricePerSqft = 245;
  else if (/fort worth|dallas|arlington|\btx\b|texas|tarrant/i.test(address))
    pricePerSqft = 195;
  else if (/atlanta|marietta|\bga\b|georgia/i.test(address)) pricePerSqft = 185;
  else if (
    /\bca\b|california|los angeles|san diego|\bny\b|seattle|denver|austin/i.test(address)
  )
    pricePerSqft = 340;
  else if (/\boh\b|ohio|detroit|indiana|memphis|st louis|\bpa\b|cleveland/i.test(address))
    pricePerSqft = 135;

  let estimatedArv = Math.round((inferredSqft * pricePerSqft) / 1000) * 1000;

  if (compMatches.length) {
    const values = compMatches
      .map((m) => parseCurrencyNumber(m[1]))
      .filter((n): n is number => !!n && n >= 60000 && n <= 3000000);
    if (values.length)
      estimatedArv =
        Math.round(values.reduce((a, b) => a + b, 0) / values.length / 1000) * 1000;
  } else if (anchor && anchor >= 100000) {
    estimatedArv = Math.round((Math.max(anchor, askNum || 0) * 1.18) / 1000) * 1000;
  } else if (askNum && askNum > 50000) {
    if (/zillow|top dollar|don't have to sell|retail/i.test(lower))
      estimatedArv = Math.round((askNum * 1.08) / 1000) * 1000;
    else estimatedArv = Math.round((askNum * 1.32) / 1000) * 1000;
  } else if (debt && debt > 30000) {
    estimatedArv = Math.round((debt * 1.85) / 1000) * 1000;
  }

  const detectedItems: RehabItem[] = [];
  let rehabTotal = Math.round(inferredSqft * 9);
  detectedItems.push({
    item: `Interior paint, flooring and turn (${inferredSqft} sqft)`,
    cost: rehabTotal,
  });

  const roofGood = isSystemYoungOrGood(conversation, /roof|shingle/i);
  const hvacGood = isSystemYoungOrGood(
    conversation,
    /hvac|\bac\b|a\/c|air condition|unit/i,
  );

  if (roofGood) {
    detectedItems.push({ item: "Roof inspected — young / good ($0 replacement)", cost: 0 });
  } else if (/roof|leak|shingle|tarp|سقف/i.test(lower)) {
    const cost = marketMode === "south_fl" ? 16000 : 11500;
    rehabTotal += cost;
    detectedItems.push({ item: "Roof replacement / leak remediation", cost });
  }

  if (hvacGood) {
    detectedItems.push({ item: "HVAC — young / good ($0 replacement)", cost: 0 });
  } else if (/\bac\b|a\/c|hvac|furnace|air condition|تكييف/i.test(lower)) {
    rehabTotal += 7500;
    detectedItems.push({ item: "HVAC condenser and air handler", cost: 7500 });
  }

  if (/kitchen|cabinet|counter|remodel|dated|original|مطبخ/i.test(lower)) {
    rehabTotal += 14000;
    detectedItems.push({ item: "Full kitchen remodel and countertops", cost: 14000 });
  }
  if (/foundation|crack|settling|slab|pier|أساسات/i.test(lower)) {
    rehabTotal += 12500;
    detectedItems.push({ item: "Foundation / structural pier adjustment", cost: 12500 });
  }
  if (/cast iron|plumb|pipe|sewer|water heater|سباكة/i.test(lower)) {
    rehabTotal += 8500;
    detectedItems.push({ item: "Plumbing / cast-iron drain line scope", cost: 8500 });
  }
  if (/pack|stuff|hoard|cleanout|trash|estate|furniture|40 years|30 years/i.test(lower)) {
    rehabTotal += 3500;
    detectedItems.push({ item: "Estate dumpster cleanout and hauling", cost: 3500 });
  }
  if (/pool|حمام سباحة/i.test(lower)) {
    rehabTotal += 6500;
    detectedItems.push({ item: "Pool resurfacing and equipment", cost: 6500 });
  }

  if (detectedItems.filter((d) => d.cost > 0).length === 1) {
    const contingency = Math.round(inferredSqft * 8);
    rehabTotal += contingency;
    detectedItems.push({
      item: "Kitchen/bath refresh and mechanical contingency",
      cost: contingency,
    });
  }

  return {
    estimatedArv,
    // Rounded to the nearest $100, not $500, so the total always equals the sum of
    // the line items the table shows above it.
    estimatedRepairs: Math.round(rehabTotal / 100) * 100,
    inferredAsking: latestAsking || askNum,
    inferredSqft,
    pricePerSqft,
    detectedItems,
  };
}

// ---------------------------------------------------------------------------
// Deal score, seller net sheet and the offer ladder
// ---------------------------------------------------------------------------
export function dealScore(math: DealMath, motivated = false): number {
  let score = 68;
  if (math.isAskingBelowMao) score += 24;
  else if (math.askingMinusMao !== null && math.askingMinusMao < 20000) score += 12;
  else if (math.askingMinusMao !== null && math.askingMinusMao > 50000) score -= 15;
  if (motivated) score += 10;
  return Math.max(15, Math.min(99, score));
}

export type NetSheetRow = { label: string; listing: number; cash: number };

export function sellerNetSheet({
  price,
  cashOffer,
  repairs = 0,
  commissionPct = 6,
  closingPct = 1.5,
  mortgagePayoff = 0,
}: {
  price: number;
  cashOffer: number;
  repairs?: number;
  commissionPct?: number;
  closingPct?: number;
  mortgagePayoff?: number;
}): { rows: NetSheetRow[]; listing: number; cash: number; difference: number } {
  const commission = Math.round((price * commissionPct) / 100);
  const closing = Math.round((price * closingPct) / 100);
  const cashClosing = Math.round(cashOffer * 0.005);
  const rows: NetSheetRow[] = [
    { label: "Sale price", listing: Math.round(price), cash: Math.round(cashOffer) },
    { label: `Agent commission (${commissionPct}%)`, listing: -commission, cash: 0 },
    {
      label: `Seller closing costs (${closingPct}%)`,
      listing: -closing,
      cash: -cashClosing,
    },
    { label: "Repairs before listing", listing: -Math.round(repairs), cash: 0 },
    {
      label: "Mortgage payoff",
      listing: -Math.round(mortgagePayoff),
      cash: -Math.round(mortgagePayoff),
    },
  ];
  const listing = rows.reduce((sum, row) => sum + row.listing, 0);
  const cash = rows.reduce((sum, row) => sum + row.cash, 0);
  return { rows, listing, cash, difference: listing - cash };
}

export function offerLadder(
  math: DealMath,
): { label: string; value: number | null; note: string }[] {
  return [
    {
      label: "Opening offer",
      value: math.opening,
      note: `MAO less the ${math.cushionPct}% cushion`,
    },
    { label: "Target", value: math.target, note: `ARV × ${math.maoPct}% − repairs − fee` },
    {
      label: "Walk-away",
      value: math.walkAway,
      note: "Never exceed: the end buyer's profit ends here",
    },
  ];
}
