/** Approved OTP message templates. Kept short to minimise SMS segmentation. */
export const OTP_TEMPLATES: Record<string, Record<string, string>> = {
  en: {
    login: "Your {app} verification code is {code}. Valid for 5 minutes. Do not share this code.",
    register: "Your {app} verification code is {code}. Valid for 5 minutes. Do not share this code.",
    link_phone: "Your {app} verification code is {code}. Valid for 5 minutes. Do not share this code.",
    recover: "Your {app} verification code is {code}. Valid for 5 minutes. Do not share this code.",
    sensitive_action: "Your {app} verification code is {code}. Valid for 5 minutes. Do not share this code.",
    "2fa": "Your {app} verification code is {code}. Valid for 5 minutes. Do not share this code.",
  },
  sw: {
    login: "Msimbo wako wa {app} ni {code}. Unatumika kwa dakika 5. Usimwambie mtu mwingine.",
    register: "Msimbo wako wa {app} ni {code}. Unatumika kwa dakika 5. Usimwambie mtu mwingine.",
    link_phone: "Msimbo wako wa {app} ni {code}. Unatumika kwa dakika 5. Usimwambie mtu mwingine.",
    recover: "Msimbo wako wa {app} ni {code}. Unatumika kwa dakika 5. Usimwambie mtu mwingine.",
    sensitive_action: "Msimbo wako wa {app} ni {code}. Unatumika kwa dakika 5. Usimwambie mtu mwingine.",
    "2fa": "Msimbo wako wa {app} ni {code}. Unatumika kwa dakika 5. Usimwambie mtu mwingine.",
  },
};

export function renderOtpTemplate(locale: string, purpose: string, appName: string, code: string): string {
  const table = OTP_TEMPLATES[locale] ?? OTP_TEMPLATES.en;
  const template = table[purpose] ?? table.login ?? OTP_TEMPLATES.en.login;
  return template.replace("{app}", appName).replace("{code}", code);
}
