type IdentitySignals = {
  same_handle?: boolean; verified_ids_conflict?: boolean; conflicts?: boolean; stable_id_matches?: boolean;
  official_org_bio_links_profile?: boolean; self_profile_links_same_personal_site?: boolean; verified_did_handle?: boolean; person_anchor?: boolean;
};

export function decideIdentity(signals: IdentitySignals) {
  if (signals.conflicts || signals.verified_ids_conflict) return { state: 'review', auto_merge: false };
  if (signals.stable_id_matches && signals.official_org_bio_links_profile && signals.self_profile_links_same_personal_site) {
    return { state: 'confirmed_professional_link', auto_merge: true };
  }
  if (signals.verified_did_handle && !signals.person_anchor) return { state: 'account_control_only', auto_merge: false };
  return { state: 'candidate', auto_merge: false };
}

export const normalized = (text: string) => text.normalize('NFKC').toLocaleLowerCase('en')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function splitLookup(input: string) {
  const [name, company] = input.trim().split(/\s+(?:at|from|из|в)\s+|\s*[|,]\s*/iu, 2);
  return { name: name?.trim() ?? '', company: company?.trim() ?? '' };
}

export function sameSubject(label: string, qualifier: string, name: string, company: string) {
  return normalized(label) === normalized(name) && (!company || normalized(qualifier) === normalized(company));
}
