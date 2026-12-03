/**
 * How an owner email shows on the sign-in screen: enough to recognise,
 * not the whole address. "jo•••@gmail.com".
 */
export function maskEmail(address: string, keep = 2): string {
  const at = address.indexOf("@");
  if (at <= 0) return address;
  if (keep >= at) return address;
  return `${address.slice(0, keep)}•••${address.slice(at)}`;
}

/**
 * Labels for several accounts on one phone. Two addresses that mask the
 * same ("jo•••@gmail.com" twice) show more letters until they differ.
 */
export function accountLabels(emails: string[]): string[] {
  const keep = emails.map(() => 2);
  for (let round = 0; round < 64; round++) {
    const labels = emails.map((e, i) => maskEmail(e, keep[i]));
    let clash = false;
    labels.forEach((l, i) => {
      if (labels.some((o, j) => j !== i && o.toLowerCase() === l.toLowerCase())) {
        keep[i]++;
        clash = true;
      }
    });
    if (!clash) return labels;
  }
  return [...emails];
}
