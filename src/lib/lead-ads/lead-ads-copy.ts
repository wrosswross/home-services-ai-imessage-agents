// Owner-facing copy for Meta lead ads health:
// the "leads stopped" Needs You item and the one owner text per stop, and the
// one item per form whose texting box Village couldn't read. Plain words, one
// ask, no em dashes, no reply keywords. The connector is emailed by Village,
// never texted (the shared number would route their reply to Vinny as a new
// homeowner), so these texts only ever go to the owner.

import type { SupportedLanguage } from "@/lib/locale/types";

export type LeadAdsStopReason =
  | "signed_out"
  | "app_removed"
  | "permission_missing"
  | "page_access_lost"
  | "leads_access_blocked"
  | "data_access_expired";

type ReasonCopy = { named: string; you: string };

type LeadAdsCopy = {
  stoppedTitle: string;
  reason: Record<LeadAdsStopReason, ReasonCopy>;
  /** "{reason}" is a reason line above; each starts lowercase or with a name. */
  stoppedLead: string;
  textEmailed: string;
  textLostPage: string;
  textReconnect: string;
  textSendLink: string;
  previewEmailed: string;
  previewLostPage: string;
  previewReconnect: string;
  previewSendLink: string;
  formCheckTitle: string;
  formCheckPreview: string;
};

export const LEAD_ADS_COPY: Record<SupportedLanguage, LeadAdsCopy> = {
  en: {
    stoppedTitle: "Meta lead ads stopped",
    reason: {
      signed_out: {
        named: "Facebook signed out the connection {name} made",
        you: "Facebook signed out your connection",
      },
      app_removed: {
        named: "{name} removed Village in Facebook settings",
        you: "Village was removed in your Facebook settings",
      },
      permission_missing: {
        named: "a permission Village needs was turned off",
        you: "a permission Village needs was turned off",
      },
      page_access_lost: {
        named: "{name} can't advertise on the Page anymore",
        you: "your Facebook account can't advertise on the Page anymore",
      },
      leads_access_blocked: {
        named: "leads access for Village was turned off in Meta Business Suite",
        you: "leads access for Village was turned off in Meta Business Suite",
      },
      data_access_expired: {
        named: "Facebook needs {name} to sign in again",
        you: "Facebook needs you to sign in again",
      },
    },
    stoppedLead: "Leads from {page} stopped coming in because {reason}.",
    textEmailed: "I emailed {name} a new link, or you can reconnect here: {url}",
    textLostPage: "Send a new link to someone who runs ads on the Page: {url}",
    textReconnect: "Reconnect here and I'll pull in the leads we missed: {url}",
    textSendLink:
      "Send a new link here and I'll pull in the leads we missed: {url}",
    previewEmailed:
      "I emailed {name} a new link. Once it's back I'll pull in the ones we missed.",
    previewLostPage:
      "Send a link to someone who can advertise on the Page from Meta lead ads on Get work, and I'll pull in the ones we missed.",
    previewReconnect:
      "Reconnect from Meta lead ads on Get work and I'll pull in the ones we missed.",
    previewSendLink:
      "Send a new link from Meta lead ads on Get work and I'll pull in the ones we missed.",
    formCheckTitle: "Can't read a form's texting box",
    formCheckPreview:
      "I couldn't read the texting box on the {form} form, so its leads come to you to call. If you'd like me to text everyone who leaves a number, change Who Vinny texts first in Meta lead ads on Get work.",
  },
  es: {
    stoppedTitle: "Las solicitudes de Meta dejaron de llegar",
    reason: {
      signed_out: {
        named: "Facebook cerró la sesión de la conexión que hizo {name}",
        you: "Facebook cerró la sesión de tu conexión",
      },
      app_removed: {
        named: "{name} quitó Village en la configuración de Facebook",
        you: "se quitó Village en tu configuración de Facebook",
      },
      permission_missing: {
        named: "se desactivó un permiso que Village necesita",
        you: "se desactivó un permiso que Village necesita",
      },
      page_access_lost: {
        named: "{name} ya no puede anunciar en la página",
        you: "tu cuenta de Facebook ya no puede anunciar en la página",
      },
      leads_access_blocked: {
        named:
          "se desactivó el acceso de Village a los clientes potenciales en Meta Business Suite",
        you: "se desactivó el acceso de Village a los clientes potenciales en Meta Business Suite",
      },
      data_access_expired: {
        named: "Facebook necesita que {name} inicie sesión de nuevo",
        you: "Facebook necesita que inicies sesión de nuevo",
      },
    },
    stoppedLead: "Las solicitudes de {page} dejaron de llegar porque {reason}.",
    textEmailed:
      "Le envié a {name} un enlace nuevo por correo, o puedes reconectarlo aquí: {url}",
    textLostPage:
      "Envía un enlace nuevo a alguien que anuncie en la página: {url}",
    textReconnect:
      "Reconéctalo aquí y traeré las solicitudes que se perdieron: {url}",
    textSendLink:
      "Envía un enlace nuevo aquí y traeré las solicitudes que se perdieron: {url}",
    previewEmailed:
      "Le envié a {name} un enlace nuevo por correo. Cuando vuelva, traeré las que se perdieron.",
    previewLostPage:
      "Envía un enlace a alguien que pueda anunciar en la página desde Anuncios de clientes potenciales de Meta en Conseguir trabajo.",
    previewReconnect:
      "Reconéctalo desde Anuncios de clientes potenciales de Meta en Conseguir trabajo y traeré las que se perdieron.",
    previewSendLink:
      "Envía un enlace nuevo desde Anuncios de clientes potenciales de Meta en Conseguir trabajo y traeré las que se perdieron.",
    formCheckTitle: "No puedo leer la casilla de mensajes de un formulario",
    formCheckPreview:
      "No pude leer la casilla de mensajes del formulario {form}, así que sus solicitudes te llegan para que llames. Si quieres que le escriba a todos los que dejan un número, cambia A quién le escribe Vinny primero en Anuncios de clientes potenciales de Meta.",
  },
  uk: {
    stoppedTitle: "Заявки з Meta більше не надходять",
    reason: {
      signed_out: {
        named: "Facebook завершив сеанс підключення, яке зробив(ла) {name}",
        you: "Facebook завершив сеанс твого підключення",
      },
      app_removed: {
        named: "{name}: Village видалено в налаштуваннях Facebook",
        you: "Village видалено в твоїх налаштуваннях Facebook",
      },
      permission_missing: {
        named: "вимкнено дозвіл, потрібний Village",
        you: "вимкнено дозвіл, потрібний Village",
      },
      page_access_lost: {
        named: "{name} більше не може рекламувати на сторінці",
        you: "твій акаунт Facebook більше не може рекламувати на сторінці",
      },
      leads_access_blocked: {
        named: "доступ Village до заявок вимкнено в Meta Business Suite",
        you: "доступ Village до заявок вимкнено в Meta Business Suite",
      },
      data_access_expired: {
        named: "Facebook просить {name} увійти знову",
        you: "Facebook просить тебе увійти знову",
      },
    },
    stoppedLead: "Заявки зі сторінки {page} більше не надходять, бо {reason}.",
    textEmailed:
      "Я надіслав {name} нове посилання на пошту, або підключи сам тут: {url}",
    textLostPage:
      "Надішли нове посилання тому, хто рекламує на сторінці: {url}",
    textReconnect: "Підключи знову тут, і я підтягну пропущені заявки: {url}",
    textSendLink:
      "Надішли нове посилання тут, і я підтягну пропущені заявки: {url}",
    previewEmailed:
      "Я надіслав {name} нове посилання на пошту. Коли підключення повернеться, я підтягну пропущені.",
    previewLostPage:
      "Надішли посилання тому, хто може рекламувати на сторінці, з розділу лід-реклами Meta.",
    previewReconnect:
      "Підключи знову в розділі лід-реклами Meta, і я підтягну пропущені.",
    previewSendLink:
      "Надішли нове посилання в розділі лід-реклами Meta, і я підтягну пропущені.",
    formCheckTitle: "Не вдається прочитати позначку про SMS у формі",
    formCheckPreview:
      "Я не зміг прочитати позначку про SMS у формі {form}, тож її заявки приходять тобі, щоб ти зателефонував. Якщо хочеш, щоб я писав усім, хто залишив номер, зміни це в налаштуваннях лід-реклами Meta.",
  },
};

export const fillLeadAdsCopy = (
  template: string,
  vars: Record<string, string>,
): string =>
  template.replace(/\{(\w+)\}/g, (match, key: string) => vars[key] ?? match);

const firstName = (name: string | null): string | null =>
  name?.trim().split(/\s+/)[0] || null;

export type StoppedCopyInput = {
  language: SupportedLanguage;
  pageName: string;
  reason: LeadAdsStopReason;
  connectorName: string | null;
  connectorEmailed: boolean;
  drawerUrl: string;
};

/** Which follow-up applies: emailed, lost Page, owner reconnects, or owner sends a link. */
function followKind(
  input: StoppedCopyInput,
): "emailed" | "lostPage" | "reconnect" | "sendLink" {
  if (input.connectorEmailed && input.connectorName) return "emailed";
  if (input.reason === "page_access_lost" && input.connectorName)
    return "lostPage";
  return input.connectorName ? "sendLink" : "reconnect";
}

function stoppedLead(input: StoppedCopyInput): string {
  const copy = LEAD_ADS_COPY[input.language] ?? LEAD_ADS_COPY.en;
  const first = firstName(input.connectorName);
  const line = copy.reason[input.reason] ?? copy.reason.signed_out;
  const reason = first
    ? fillLeadAdsCopy(line.named, { name: first })
    : line.you;
  return fillLeadAdsCopy(copy.stoppedLead, { page: input.pageName, reason });
}

/** The owner's one text per stop. */
export function leadAdsStoppedText(input: StoppedCopyInput): string {
  const copy = LEAD_ADS_COPY[input.language] ?? LEAD_ADS_COPY.en;
  const vars = {
    name: firstName(input.connectorName) ?? "",
    url: input.drawerUrl,
  };
  const follow = {
    emailed: copy.textEmailed,
    lostPage: copy.textLostPage,
    reconnect: copy.textReconnect,
    sendLink: copy.textSendLink,
  }[followKind(input)];
  return `${stoppedLead(input)} ${fillLeadAdsCopy(follow, vars)}`;
}

/** The Needs You item's title and preview. */
export function leadAdsStoppedTask(input: StoppedCopyInput): {
  title: string;
  preview: string;
} {
  const copy = LEAD_ADS_COPY[input.language] ?? LEAD_ADS_COPY.en;
  const vars = { name: firstName(input.connectorName) ?? "" };
  const follow = {
    emailed: copy.previewEmailed,
    lostPage: copy.previewLostPage,
    reconnect: copy.previewReconnect,
    sendLink: copy.previewSendLink,
  }[followKind(input)];
  return {
    title: copy.stoppedTitle,
    preview: `${stoppedLead(input)} ${fillLeadAdsCopy(follow, vars)}`,
  };
}

export function leadAdsFormCheckTask(input: {
  language: SupportedLanguage;
  formName: string;
}): { title: string; preview: string } {
  const copy = LEAD_ADS_COPY[input.language] ?? LEAD_ADS_COPY.en;
  return {
    title: copy.formCheckTitle,
    preview: fillLeadAdsCopy(copy.formCheckPreview, { form: input.formName }),
  };
}
