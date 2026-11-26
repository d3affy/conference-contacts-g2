// Geographic membership from the UN M49 overview. EU dates are from the Council accession timeline.
export const europeReferenceVersion = 'un-m49/eu-2026-11-25';
const europe = new Set('AD AL AT AX BA BE BG BY CH CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM UA VA'.split(' '));
const euDates: Record<string, string> = {};
for (const [date, countries] of [
  ['1993-11-01','BE FR DE IT LU NL DK IE GB GR PT ES'], ['1995-01-01','AT FI SE'],
  ['2004-05-01','CY CZ EE HU LV LT MT PL SK SI'], ['2007-01-01','BG RO'], ['2013-07-01','HR'],
]) for (const country of countries.split(' ')) euDates[country] = date;
const isDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
const region = new Intl.DisplayNames('en', {type: 'region', fallback: 'none'});

type Deal = { actor?: string; recipient?: string; source?: string; deal_status?: string; instrument?: string; geography_kind?: string; country?: string;
  on?: string | null; date_range?: [string,string]; partner_role_evidence?: string | null; whole_deal_usd?: number; allocated_to_PL?: number | null };

export function europeDeal(deal: Deal) {
  const verdict = (bucket: string, reason: string) => ({ bucket, reason });
  if (!deal.actor || !deal.recipient || !deal.source) return verdict('insufficient','missing_deal_evidence');
  if (!['signed','closed','disbursing','invested'].includes(deal.deal_status ?? '')) return verdict('insufficient','not_executed');
  if (!['equity','convertible_preferred','convertible_equity'].includes(deal.instrument ?? '')) {
    return verdict('wrong_instrument', deal.instrument === 'grant' ? 'public_award' : 'different_instrument');
  }
  if (deal.geography_kind === 'investor_hq') return verdict('insufficient','investor_office_only');
  if (deal.geography_kind === 'fund_mandate') return verdict('insufficient','mandate_only');
  if (!['deployment_country','target_operating_country'].includes(deal.geography_kind ?? '')) return verdict('insufficient','no_deployment_country');
  const country = deal.country ?? '';
  if (!/^[A-Z]{2}$/.test(country) || country === 'ZZ' || !region.of(country)) return verdict('insufficient','unknown_country');
  let reason = 'm49_europe';
  if (!europe.has(country)) {
    const membership = euDates[country];
    if (!membership) return verdict('outside','named_non_european_deployment');
    if (isDate(deal.on)) {
      if (deal.on < membership) return verdict('outside','neither_at_date');
    } else if (deal.date_range?.length === 2 && deal.date_range.every(isDate) && deal.date_range[0] <= deal.date_range[1]) {
      if (deal.date_range[1] < membership) return verdict('outside','neither_at_date');
      if (deal.date_range[0] < membership) return verdict('insufficient','accession_during_uncertain_interval');
    } else return verdict('insufficient','missing_date');
    reason = 'eu_at_date';
  }
  if (deal.geography_kind === 'target_operating_country') return verdict('target_only','no_deployment_country');
  if (deal.partner_role_evidence === null) reason = 'fund_not_individual';
  if (deal.whole_deal_usd && deal.allocated_to_PL === null) reason = 'allocation_unknown';
  return verdict('strict_match', reason);
}
