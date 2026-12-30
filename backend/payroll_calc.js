// Payroll calculation engine for XeraHR (SeraHR)
// - BPJS employee shares (JHT 2%, JP 1% capped, Kesehatan 1% capped)
// - PPh 21 monthly withholding via TER tables (PP 58/2023, data in ter_tables.json)
// - December true-up via Article 17 progressive rates + PTKP (exact statutory method)
// - Overtime pay per Kepmenakertrans No. 102/MEN/VI/2004 (hourly wage = monthly wage / 173)
const TER_TABLES = require('./ter_tables.json');

const PTKP_BASE = 54000000;
const PTKP_MARRIED = 4500000;
const PTKP_PER_DEPENDENT = 4500000;
const PTKP_MAX_DEPENDENTS = 3;

const BPJS_JP_CAP = 10042300;
const BPJS_KES_CAP = 12000000;

function isMarried(emp) {
  const s = String((emp && emp.maritalStatus) || '').trim().toLowerCase();
  return s === 'menikah' || s === 'kawin' || s === 'married';
}

function dependentCount(emp) {
  const n = Array.isArray(emp && emp.familyMembers) ? emp.familyMembers.length : Number((emp && emp.dependents) || 0);
  return Math.max(0, Math.min(PTKP_MAX_DEPENDENTS, n || 0));
}

// Returns e.g. { status: 'K/1', annualPtkp: 63000000, category: 'B' }
function ptkpFor(emp) {
  const married = isMarried(emp);
  const deps = dependentCount(emp);
  const status = `${married ? 'K' : 'TK'}/${deps}`;
  const annualPtkp = PTKP_BASE + (married ? PTKP_MARRIED : 0) + deps * PTKP_PER_DEPENDENT;
  let category = 'A';
  if ((!married && deps >= 2) || (married && (deps === 1 || deps === 2))) category = 'B';
  if (married && deps >= 3) category = 'C';
  return { status, annualPtkp, category, married, dependents: deps };
}

function terRateFor(category, grossMonthly) {
  const table = TER_TABLES[category] || TER_TABLES.A;
  for (const [cap, rate] of table.brackets) {
    if (cap === null || grossMonthly <= cap) return rate;
  }
  return 0.34;
}

function pph21Monthly(emp, grossMonthly) {
  const { status, category } = ptkpFor(emp || {});
  const rate = terRateFor(category, grossMonthly);
  return {
    amount: Math.round(grossMonthly * rate),
    rate,
    rateLabel: `${(rate * 100).toFixed(2)}%`,
    category,
    ptkpStatus: status,
    tableVerified: !!(TER_TABLES[category] && TER_TABLES[category].verified)
  };
}

// Article 17 progressive annual tax on taxable income (PKP), rounded down to full thousands per law.
function pph21AnnualProgressive(pkpAnnual) {
  let pkp = Math.max(0, Math.floor(pkpAnnual / 1000) * 1000);
  const layers = [
    { width: 60000000, rate: 0.05 },
    { width: 190000000, rate: 0.15 },
    { width: 250000000, rate: 0.25 },
    { width: 4500000000, rate: 0.30 },
    { width: Infinity, rate: 0.35 }
  ];
  let tax = 0;
  for (const layer of layers) {
    if (pkp <= 0) break;
    const chunk = Math.min(pkp, layer.width);
    tax += chunk * layer.rate;
    pkp -= chunk;
  }
  return Math.round(tax);
}

// December withholding = exact annual liability (Art. 17 after PTKP, incl. 5% biaya jabatan capped Rp 6.000.000/year)
// minus what was withheld Jan-Nov via TER. Negative results mean over-withholding (refund handling is a policy decision).
function decemberTrueUp(emp, annualGross, withheldJanNov, annualOccupationalExpenses = null) {
  const { annualPtkp, status } = ptkpFor(emp || {});
  const occ = annualOccupationalExpenses === null
    ? Math.min(Math.round(annualGross * 0.05), 6000000)
    : annualOccupationalExpenses;
  const pkp = Math.max(0, annualGross - occ - annualPtkp);
  const annualTax = pph21AnnualProgressive(pkp);
  return {
    annualGross,
    occupationalExpenses: occ,
    annualPtkp,
    ptkpStatus: status,
    pkp,
    annualTax,
    withheldJanNov,
    decemberAmount: annualTax - withheldJanNov
  };
}

function bpjsShares(baseSalary) {
  const base = Number(baseSalary) || 0;
  const jht = Math.round(base * 0.02);
  const jp = Math.round(Math.min(base, BPJS_JP_CAP) * 0.01);
  const kes = Math.round(Math.min(base, BPJS_KES_CAP) * 0.01);
  return { jht, jp, tk: jht + jp, kes };
}

// Overtime per Kepmenakertrans 102/2004.
// wageBase = monthly wage used for the hourly rate (basic salary + fixed allowances).
// Weekday: 1st hour 1.5x, subsequent hours 2x.
// Rest day / holiday: 6-day work week -> hours 1-7 at 2x, hour 8 at 3x, hours 9-10 at 4x.
//                     5-day work week -> hours 1-8 at 2x, hour 9 at 3x, hours 10-11 at 4x.
function overtimePay({ wageBase, weekdayHours = 0, restDayHours = 0, workDaysPerWeek = 6 }) {
  const hourly = (Number(wageBase) || 0) / 173;
  const wd = Math.max(0, Number(weekdayHours) || 0);
  const weekdayAmount = wd > 0 ? hourly * 1.5 + Math.max(0, wd - 1) * hourly * 2 : 0;

  const rd = Math.max(0, Number(restDayHours) || 0);
  const doubleCap = workDaysPerWeek === 5 ? 8 : 7;
  let restAmount = 0;
  let remaining = rd;
  const take = (hours, mult) => {
    const h = Math.max(0, Math.min(remaining, hours));
    restAmount += h * hourly * mult;
    remaining -= h;
  };
  take(doubleCap, 2);
  take(1, 3);
  take(2, 4);
  if (remaining > 0) restAmount += remaining * hourly * 4;

  return {
    hourlyWage: Math.round(hourly),
    weekdayHours: wd,
    restDayHours: rd,
    weekdayAmount: Math.round(weekdayAmount),
    restDayAmount: Math.round(restAmount),
    total: Math.round(weekdayAmount + restAmount)
  };
}

module.exports = {
  ptkpFor,
  terRateFor,
  pph21Monthly,
  pph21AnnualProgressive,
  decemberTrueUp,
  bpjsShares,
  overtimePay,
  PTKP: { base: PTKP_BASE, married: PTKP_MARRIED, perDependent: PTKP_PER_DEPENDENT, maxDependents: PTKP_MAX_DEPENDENTS }
};
