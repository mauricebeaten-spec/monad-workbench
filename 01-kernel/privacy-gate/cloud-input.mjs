// Match known credential and identity formats before a cloud-bound request is built.
// Free-form secrets and the contents of an image or recording cannot be classified by a regex.
export function sensitiveCloudText(value) {
  const text = value.normalize('NFKC').replace(/\p{Cf}/gu, '');
  const credentials = /-----BEGIN (?:[A-Z ]*PRIVATE KEY|OPENSSH PRIVATE KEY)-----|\b(?:sk-(?:proj-|svcacct-)?[\w-]{12,}|AIza[\w-]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}|gh[pousr]_[\w]{15,}|github_pat_[\w]{20,}|xox[baprs]-[\w-]{10,})\b/i;
  const assigned = /(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|password|passwd|密码|密钥|口令|验证码|身份证号?|护照号?|银行卡号?|信用卡号?)["']?\s*[:=：]\s*["']?[^\s"',}]{3,}|\bbearer\s+[a-z0-9_.~+/=-]{8,}/i;
  // Delimited card and identity numbers, including formatted cards and PRC IDs ending in X.
  const account = /(?<![0-9])(?:[0-9][ \t-]?){12,18}[0-9](?![0-9])|(?<![0-9])[0-9]{17}X(?![A-Z0-9])|\b[A-Z]{1,2}\d{7,9}\b/i;
  return credentials.test(text) || assigned.test(text) || account.test(text);
}

export function localDesignMaterial(value) {
  return /(?:ISO-10303-21|facet\s+normal\s+[-\d.]|(?:^|[\s"'/\\])[\w.-]+\.(?:step|stp|stl|3mf|sldprt|f3d|iges|igs|obj|blend)(?:$|[\s"',;])|成人个护.{0,20}(?:生图|建模|概念图)|(?:生图|建模|概念图).{0,20}成人个护)/i.test(value);
}
