---
tags: [backend, api, vercel, serverless]
---
# 10 - API Vercel

⬅️ [[Home]] · sorgente: `apps/web/api/` · runtime: Vercel Functions

Endpoint serverless su Vercel (distinti dalle [[09 - Edge Functions]] Supabase). Usano gli helper in `apps/web/src/server/` → [[07 - Frontend - Lib e Hooks]].

## 💳 Pagamenti Bunq (`apps/web/api/payments/bunq/`) → [[11 - Pagamenti Bunq]]
| Endpoint | Metodo | Scopo |
|---|---|---|
| `request.ts` | POST | crea request-inquiry Bunq con `counterparty_alias` sull'email del payer autenticato, ricalcola importo, salva `voyage_booking_deposits`, arma la deadline pagamento 48h, accoda email `payment_pending`, ritorna link `bunq.me`. Se il payer usa Bunq con quella email può accettare la richiesta anche dall'app. `409` se importo > €500 |
| `status.ts` | GET | fallback polling: ri-verifica lo stato del pagamento per `bookingRequestId`, azzera la deadline quando non restano pending e accoda `payment_received` |
| `webhook.ts` | POST | riceve callback Bunq alla liquidazione, azzera la deadline quando non restano pending e accoda `payment_received` |
| `webhook-setup.ts` | GET/POST | operativo, `Authorization: Bearer CRON_SECRET`. GET: filtri di notifica Bunq registrati (secret oscurato) + prova a vuoto sugli ultimi movimenti in entrata (causale estratta, deposito corrispondente, importo, se il webhook lo liquiderebbe). POST: registra `MUTATION` e `REQUEST` sull'URL del webhook, lasciando intatti gli altri filtri. Gira nella function per riusare l'installazione Bunq salvata su Supabase |
| `bank-transfer.ts` | POST | flusso bonifico bancario selezionabile dall'utente o usato come fallback per importi oltre limite Bunq; ritorna IBAN/causale, salva `voyage_booking_deposits`, usa stessa deadline 48h ed email `payment_pending` |
| `membership/request.ts` | POST | crea request-inquiry Bunq con `counterparty_alias` sull'email del payer autenticato per un tier **BITE Crew**, ricalcola importo da `membership_tiers`, salva `membership_payments`, ritorna link `bunq.me` → [[23 - Community]] |
| `membership/status.ts` | GET | polling del pagamento Crew Pass: se Bunq risulta pagato, marca `membership_payments.paid` e crea/aggiorna `membership_subscriptions` |

La scelta tra pagamento online e bonifico avviene in `PaymentMethodDialog` dopo la creazione della richiesta booking; solo dopo la scelta il client chiama uno dei due endpoint pagamento. Per i bonifici, `status.ts` e `webhook.ts` convalidano solo movimenti in entrata che combaciano per causale e importo.

## 🎥 Community / LiveKit (`apps/web/api/community/`) → [[23 - Community]]
| Endpoint | Metodo | Scopo |
|---|---|---|
| `livekit-token.ts` | POST | autentica l'utente Supabase, verifica accesso al live event, genera token LiveKit server-side e ritorna `url`, `token`, `roomName`; i membri ricevono solo subscribe/viewer, solo gli admin ricevono publish/screen/audio/video e room admin |

## 📅 Booking (`apps/web/api/bookings/`)
- `invite.ts` — invito partecipanti a una prenotazione; autorizza il lead della prenotazione o un admin, accetta `language` (`it`/`en`) dalla UI corrente e invia `voyage-participant-invite` agli ospiti pending → [[13 - Booking Voyage]]
- `status.ts` — transizioni terminali `cancelled`/`rejected` con policy rimborso Bunq prima del cambio stato: admin 100%, utente 100/50/0 in base ai giorni dalla partenza, proposta admin rifiutata 100% → [[11 - Pagamenti Bunq]]

## ✉️ Mail admin (`apps/web/api/email/`, `apps/web/api/webhooks/email/`) → [[12 - Newsletter ed Email]]
| Endpoint | Metodo | Scopo |
|---|---|---|
| `email/inbox.ts` | GET | lista inbox/sent e contatori per la pagina `/admin/mail`; accetta `view` e `q` per cercare su mittente, destinatari, oggetto, corpo, stato e data; idrata i messaggi inbound legacy senza corpo recuperandoli da Resend quando hanno `resend_email_id`; allega `thread_messages` con inbound+sent della stessa conversazione |
| `email/send.ts` | POST | invio mail ordinarie da `@biteproject.it` e automatiche/newsletter da `@mail.biteproject.it` via Resend; accetta `replyToMessageId` e invia gli header `In-Reply-To`/`References` per mantenere il thread; supporta allegati base64 dalla console admin con limite server-side |
| `email/attachment.ts` | GET | genera o rinnova un `download_url` firmato Resend per gli allegati inbound di `/admin/mail`, autenticando l'admin prima di chiamare `GET /emails/receiving/:id/attachments/:attachment_id` |
| `email/message.ts` | POST | azioni admin sui messaggi inbound: letto/non letto, preferita, archivio, spam, delete; le azioni che rendono la mail gestita revocano anche le notifiche push PWA con tag `mail:<id>` |
| `webhooks/email/inbound.ts` | POST | webhook Resend per email ricevute e tracking delivery/open/click/bounce; per `email.received` recupera corpo, header e attachment metadata dalla Received Emails API prima di salvare in `inbound_emails`. Accetta payload finti solo con `Authorization: Bearer INTERNAL_MAIL_WEBHOOK_TEST_SECRET`, per test end-to-end di mail admin e Web Push senza disabilitare la firma Svix Resend |

## 🔎 SEO / crawler
- `sitemap.ts` — sitemap dinamica (esposta come `/sitemap-live.xml` via rewrite `vercel.json`)
- `prerender.ts` — prerendering per bot/crawler, in coppia con `middleware.ts` a livello edge. Per `logbook` e `voyages` genera HTML server-side con liste `<a>` IT/EN verso tutti i contenuti pubblici; per articoli e rotte genera canonical/hreflang, OpenGraph/Twitter, JSON-LD (`BlogPosting`/`Trip`), testo ed internal linking. Per le pagine statiche SEO-sensitive aggiunge anche sezioni HTML e JSON-LD specifici: `/crew` include Spritz/Deerberg Beryll 32 e la ciurma; `/collaborations` include ricerca sul campo in mare, citizen science, creator/editoriale e brand partnership documentate da uso reale.
- `llms.ts` — proxy same-origin per `public-llms`, esposto come `/llms.txt` e `/llms-full.txt`, così gli agenti AI leggono il feed dal dominio canonico.
- `og/voyage.ts` — `GET /api/og/voyage?slug=<slug|id>`: immagine di anteprima social di una rotta, 1200×630 PNG con la mappa del percorso su base CARTO. Legge i viaggi pubblicati con la chiave publishable, disegna geometria, soste narrative e marker partenza/arrivo, e risponde con cache CDN di un giorno. Se la rotta non esiste o non ha coordinate reindirizza a `/og-image.jpeg`. Rendering in `apps/web/src/server/og/` → [[14 - Mappe e Layer Geospaziale]]

## 🤖 MCP admin (`apps/web/api/mcp/`) → [[25 - MCP Admin]]
| Endpoint | Metodo | Scopo |
|---|---|---|
| `index.ts` | POST/GET/DELETE | server MCP del backoffice su `/api/mcp` (alias `/mcp`): trasporto Streamable HTTP stateless, autenticato con token `bite_mcp_...` e ruolo admin ancora valido. Espone i tool di piano editoriale, articoli e newsletter |
| `tokens.ts` | GET/POST/DELETE | emissione, elenco e revoca dei token MCP; autenticato con l'access token Supabase dell'admin. Il valore in chiaro del token esiste solo nella risposta alla POST |

## 🚨 Registro errori (PynkStudio)
| Endpoint | Metodo | Scopo |
|---|---|---|
| `errors.ts` | POST | riceve gli errori del browser delle quattro app (`shared/errors/report.ts`) e li inoltra; solo same-origin, max 16 KB, max 20/min per client, campi scelti uno a uno, risponde `204` |

Lato server `apps/web/src/server/error-report.ts`: `withErrorReport` avvolge ogni funzione (eccezioni non gestite e risposte 5xx), `logError` sostituisce `console.error` dove l'errore è gestito (anche i webhook che rispondono comunque `200`). Email, telefoni, IBAN, token e query string vengono tolti prima dell'invio a `https://admin.pynkstudio.eu/api/ingest/errors`. Serve `PYNK_ERRORS_KEY`; senza, non parte nulla.

**Una funzione nuova in `api/` va esportata con `export default withErrorReport(handler)`.**

Non coperti: Edge middleware (`middleware.ts`), Edge Functions Supabase, errori catturati senza `logError`, errori del browser prima del caricamento del bundle.

## Note
- Il rendering delle immagini OG vive in `apps/web/src/server/og/` (`route-map.ts`, `raster.ts`, `png.ts`, `font.ts`): niente `sharp` né `canvas`, solo `node:zlib` — il runtime serverless non ha binari nativi.
- La logica MCP server-side vive in `apps/web/src/server/mcp/` (`server.ts`, `registry.ts`, `auth.ts`, `audit.ts`, `markdown.ts`, `tools/`).
- La logica Bunq server-side vive in `apps/web/src/server/bunq/` (`client.ts`, `payment-requests.ts`, `deposit-resolver.ts`, `refunds.ts`, `bank-details.ts`, `supabase.ts`).
- Gli importi sono **sempre ricalcolati lato server** (`apps/web/src/lib/booking-deposit.ts`), mai fidati dal client.
- Gli importi membership sono ricalcolati lato server da `membership_tiers`, separati dai depositi booking.
- I token LiveKit sono sempre firmati server-side; il client non vede mai `LIVEKIT_API_SECRET`. La policy dei grant è coerente con live tipo YouTube: viewer per membri, regia solo admin.

## Collegamenti
- [[11 - Pagamenti Bunq]] · [[13 - Booking Voyage]] · [[14 - Mappe e Layer Geospaziale]] · [[18 - Deploy e Configurazione]] · [[23 - Community]] · [[25 - MCP Admin]]
