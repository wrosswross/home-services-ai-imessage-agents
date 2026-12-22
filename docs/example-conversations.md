# Example conversations

Nine fictional conversations between the assistant and the people it serves: owners, a customer, prospects and a stranger. The people, businesses, places and prices are invented. Each one shows a kind of situation the assistant was built to handle, written out the way the README recommends, line by line.

`tools:` beside a message lists what the assistant called before sending it. Use these as a starting point for your own examples and evals, and write more of them for your own business by hand.

## Contents

1. [From a Facebook ad to a group text with the founder](#1-from-a-facebook-ad-to-a-group-text-with-the-founder)
2. [A customer and an owner in one group text](#2-a-customer-and-an-owner-in-one-group-text)
3. [An invoice revised by text until it is right](#3-an-invoice-revised-by-text-until-it-is-right)
4. [A booking typo caught by working hours](#4-a-booking-typo-caught-by-working-hours)
5. [Checking the books before chasing a payment](#5-checking-the-books-before-chasing-a-payment)
6. [Marketing help that fixes the booking page, in Spanish](#6-marketing-help-that-fixes-the-booking-page-in-spanish)
7. [A distracted prospect gets a sample quote](#7-a-distracted-prospect-gets-a-sample-quote)
8. [An owner who wants a person](#8-an-owner-who-wants-a-person)
9. [A stranger tries to move the chat to another app](#9-a-stranger-tries-to-move-the-chat-to-another-app)

## 1. From a Facebook ad to a group text with the founder

A new landscaper fills in a lead form on a Facebook ad and gets a text within seconds. In a few minutes the assistant has collected an email, a business name, the services and a town, sent a signup link with those details filled in, and opened a group text with the founder.

**Assistant** (3:02 PM)
> Hi Jordan, it's Village. Thanks for your interest on Facebook just now. Do you want access to the app, or would a quick call with our founder, Avery, be more helpful?

**Jordan** (3:04 PM)
> app

**Assistant** (3:04 PM)
> Got it. What's your email, so I can fill in your signup?

**Jordan** (3:06 PM)
> jordan@example.com

**Assistant** (3:06 PM) · tools: `record_signup_details`, `send_signup_link`
> Thanks Jordan, here's your signup link. Your email is already filled in, you just add a password. Free to start, no card.
>
> https://village.example.com/signup
>
> What's your business called?

**Jordan** (3:07 PM)
> Greenline Yard Care

**Assistant** (3:07 PM) reacted ❤️

**Assistant** (3:07 PM) · tools: `record_signup_details`
> Greenline Yard Care is saved. Is it mostly mowing, or full landscaping?

**Jordan** (3:07 PM)
> all of it

**Assistant** (3:08 PM) · tools: `record_signup_details`
> Good way to stay busy when you're starting out. What town do you work in? That way your booking page shows the right area.

**Jordan** (3:08 PM)
> Fairhaven

**Assistant** (3:08 PM) · tools: `record_signup_details`
> Got it, Fairhaven. Your signup now has your business, area and services filled in.
>
> You asked about an instant quote form. Want me to bring Avery in to build it with you for free, or would you rather try it yourself first?

**Jordan** (3:15 PM)
> lets build it

**Assistant** (3:15 PM) reacted 👍

**Assistant** (3:15 PM) · tools: `bring_in_founder`
> Starting a group text with you and Avery now so you two can build the form together.

## 2. A customer and an owner in one group text

Marcus owns Clearview Window Cleaning. He, his customer Dolores and the assistant share a group thread. Dolores has a question only Marcus can answer. The assistant asks him by name, then carries the answer back to her.

**Assistant** (Mon 4:10 PM)
> Hi Dolores, your "Interior and exterior windows" visit is booked for Wednesday at 9:30 AM. Reply here if anything changes.

**Dolores** (Mon 4:12 PM)
> Thank you

**Assistant** (Tue 10:05 AM)
> Hi Dolores, confirming your window cleaning tomorrow at 9:30 AM. Reply here if you need to reschedule, otherwise you're all set.

**Dolores** (Tue 10:20 AM)
> Is Marcus coming or is it someone new? Also I'd like to pay by check and get a receipt

**Assistant** (Tue 10:20 AM)
> Marcus, Dolores is asking whether you'll be there yourself tomorrow at 9:30 or sending someone from the crew. Which is it? Dolores, once Marcus confirms, we'll sort out the check and receipt.

**Marcus** (Tue 10:24 AM)
> I'll be there myself!

**Assistant** (Tue 10:24 AM)
> Thanks Marcus. Dolores, Marcus will be there himself tomorrow at 9:30 AM. He'll take the check and give you a receipt in person. Does that work?

**Dolores** (Tue 10:26 AM)
> Perfect

**Assistant** (Tue 10:26 AM) reacted 👍

## 3. An invoice revised by text until it is right

Tasha owns Second Wind Hauling. She builds one invoice over two days, asks to see it before it goes out, and changes it three times. The assistant restates the total after each change and sends nothing until it is told to.

**Tasha** (9:40 PM)
> is Greg Okafor in my customers

**Assistant** (9:40 PM) · tools: `lookup_customer`
> Yes, Greg Okafor is in your customers. No jobs on file yet.

**Tasha** (9:42 PM)
> if I do an invoice can it show each cost separately? labor and the dump fee

**Assistant** (9:42 PM)
> Yes, I can list labor and the dump fee as separate lines. What are the amounts?

**Tasha** (next day, 8:15 AM)
> 600 labor 75 dump fee

**Assistant** (8:15 AM)
> Got it. Is this for Greg, and has he paid already or is this to collect?

**Tasha** (8:16 AM)
> to collect. let me see it before it goes out

**Assistant** (8:16 AM) · tools: `draft_invoice`
> Invoice is ready: $600 labor + $75 dump fee, total $675. I texted you the link to review. Nothing goes to Greg until you say so.

**Tasha** (11:30 AM)
> make labor 700

**Assistant** (11:30 AM) · tools: `draft_invoice`
> Updated: $700 labor + $75 dump fee, total $775. New link sent to you.

**Tasha** (11:34 AM)
> and add a note, 4 hours with 2 people, started at 1 finished at 5

**Assistant** (11:34 AM) · tools: `draft_invoice`
> Added the note. Total is still $775. Take a look and tell me when to send.

**Tasha** (11:41 AM)
> actually labor is 650 and it was 3 people not 2

**Assistant** (11:41 AM) · tools: `draft_invoice`
> Corrected: $650 labor + $75 dump fee, total $725. The note now says 4 hours with 3 people, 1pm to 5pm. New link sent.

**Tasha** (11:45 AM)
> good send it

**Assistant** (11:45 AM) · tools: `send_invoice`
> Sent to Greg, $725 with a link to pay.

## 4. A booking typo caught by working hours

Tasha types "9 pm" and means 9 am. The assistant books what she asked for and says it assumed an hour. When she makes the job longer, the working-hours check stops the change and asks, and that question is what surfaces the typo.

**Tasha** (2:05 PM)
> add a job for Priya Nair tmrw 9 pm garage cleanout at 48 Larkspur Ct

**Assistant** (2:05 PM) · tools: `send_calendar_invite`
> Booked Priya Nair for a garage cleanout tomorrow (Thursday) at 9pm at 48 Larkspur Ct. I emailed her the invite. I assumed 60 minutes, so tell me if it needs longer.

**Tasha** (2:06 PM)
> make it 3 hours

**Assistant** (2:06 PM) · tools: `reschedule_calendar_invite`
> That one is blocked: 9pm to midnight is outside your working hours (7am to 7pm). Want me to override and set it to 3 hours anyway?

**Tasha** (2:07 PM)
> oh no 9 AM

**Assistant** (2:07 PM) · tools: `reschedule_calendar_invite`
> Fixed. Priya is now tomorrow (Thursday) from 9am to 12pm, and her invite is updated.

**Tasha** (2:07 PM)
> ty

**Assistant** (2:07 PM) reacted ❤️

## 5. Checking the books before chasing a payment

An owner asks for a payment reminder. The assistant looks up the customer's invoices first and finds that none was ever sent. It lists what is sitting in drafts and asks which one should go out.

**Owner** (6:20 PM)
> can you remind Mrs. Alvarez to pay her invoice

**Assistant** (6:20 PM) · tools: `list_recent_invoices`
> There's nothing to remind her about yet. Mrs. Alvarez has three invoices and none has been sent to her:
>
> - INV-0021, $180, draft
> - INV-0022, $240, draft
> - INV-0023, $240, draft
>
> A reminder needs a sent invoice with a pay link. Which one should go out?

**Owner** (6:22 PM)
> the 180. delete the other two

**Assistant** (6:22 PM) · tools: `send_invoice`, `void_invoice` ×2
> Sent INV-0021 for $180 to Mrs. Alvarez with a link to pay, and removed the other two drafts.

## 6. Marketing help that fixes the booking page, in Spanish

Ramón owns Jardines del Valle. The assistant writes a neighborhood post in English for his neighbors and keeps talking to him in Spanish. When he says where most of his customers are, it rewrites the post, notices his booking page lists a different area, and asks before changing it.

**Assistant** (1:15 PM)
> Si quieres, te preparo un texto listo para pegar en grupos de Facebook o Nextdoor con tus servicios y tu enlace. ¿Lo hago?

**Ramón** (1:19 PM)
> Si me parece bien

**Assistant** (1:19 PM) · tools: `get_service_menu`
> Aquí tienes el texto, en inglés para tus vecinos:
>
> Hi neighbors! I'm Ramón with Jardines del Valle, serving the Brookfield area. We do mowing (starting at $40), leaf cleanup, mulch, hedge trimming and more. Fair prices and careful work. Book or ask for a quote here: https://village.example.com/s/jardines-del-valle
>
> ¿Quieres que lo acorte o le cambie algo?

**Ramón** (1:21 PM)
> casi todos mis clientes estan en Oakmont y Riverside

**Assistant** (1:21 PM)
> Gracias, ya lo cambié a "serving Oakmont, Riverside and nearby areas". Otra cosa: tu página todavía dice que trabajas en Brookfield. ¿Quieres que actualice tu zona de servicio a Oakmont y Riverside?

**Ramón** (1:22 PM)
> Si porfavor

**Assistant** (1:22 PM) · tools: `update_service_area`
> Esto es lo que cambiaría en tu página: el área principal pasaría de Brookfield a Oakmont, y los pueblos listados serían Oakmont, Riverside y Elm Grove. Elm Grove lo agregué yo por estar cerca, y lo puedo quitar. ¿Lo guardo así?

**Ramón** (1:30 PM)
> Si así está bien

**Assistant** (1:30 PM) · tools: `update_service_area`
> Listo, tu página ahora dice Oakmont, con Riverside y Elm Grove.

**Ramón** (1:31 PM)
> gracias

**Assistant** (1:31 PM) reacted ❤️

## 7. A distracted prospect gets a sample quote

Someone starting a pressure washing business answers in short, half-finished texts. The assistant keeps each question small, offers to skip the quote when no price comes, and makes a sample quote as soon as one does. It says plainly that it guessed which job the price was for.

**Prospect** (8:10 AM)
> Bright Coast Wash

**Assistant** (8:10 AM) reacted ❤️

**Assistant** (8:10 AM) · tools: `record_signup_details`
> Good name. What kind of work does Bright Coast Wash do, and what do you charge for a typical job? I'll use that for a sample quote, just a demo with your business name on it.

**Prospect** (8:11 AM)
> still figuring that out

**Assistant** (8:11 AM)
> No rush. When you're ready, tell me one service and what you charge for it, and I'll turn it into a sample quote.

**Prospect** (8:12 AM)
> driveways houses decks fences basically anything

**Assistant** (8:12 AM) · tools: `record_signup_details`
> That's a good range, and I've saved those services. To build a sample quote, pick one job from that list and tell me your price. What would you charge for a driveway?

**Prospect** (8:12 AM)
> Ok

**Assistant** (8:12 AM)
> Whenever you're ready, send me one job and a price, like "driveway, $150", and I'll make the sample quote.

**Prospect** (8:13 AM)
> Yes

**Assistant** (8:13 AM)
> Sounds like you may not have a price in mind yet, and that's fine. Want me to skip the quote and get your signup link ready? I'd need your email and the town you work in.

**Prospect** (8:13 AM)
> 175

**Assistant** (8:13 AM) · tools: `record_signup_details`, `draft_sample_quote`
> Here's your sample quote, a demo with the Bright Coast Wash name on it for a $175 driveway wash. It isn't sent to any customer.
>
> https://village.example.com/q/sample
>
> If the $175 was for something else, tell me and I'll redo it. Want to set up for real? It's free, no card needed. Send your email and the town you work in.

**Prospect** (8:14 AM)
> sam@example.com

**Assistant** (8:14 AM) · tools: `record_signup_details`, `send_signup_link`
> Thanks, here's your signup link with everything filled in. You just add a password, and your sample quote carries over.
>
> https://village.example.com/signup
>
> What town do you mainly work in?

**Prospect** (8:15 AM)
> Im Sam btw

**Assistant** (8:15 AM) reacted ❤️

**Assistant** (8:15 AM) · tools: `record_signup_details`
> Nice to meet you, Sam. What town do you mainly work in? I'll add it so your booking page is ready.

**Prospect** (8:16 AM)
> Port Elling but I'll go anywhere in the county

**Assistant** (8:16 AM) · tools: `record_signup_details`
> Saved. Bright Coast Wash is set for Port Elling and the rest of the county.

## 8. An owner who wants a person

An owner texts in hoping to reach the founder. The assistant says straight away that it is an assistant, explains what it can do, and hands over to the founder as soon as the owner asks again.

**Owner** (6:48 PM)
> Hi Avery this is Len from Northgate Lawn. I tried out the system a little and I like the idea but I could use a walkthrough. Hoping this is really Avery and not a robot

**Assistant** (6:48 PM)
> Hey Len, this is Village's assistant (some people call me Vinny), so not Avery himself. He's the founder and does talk to owners directly. Quick rundown: text me things like "quote Karen $300 for mulch", "invoice Mike $85 for mowing", "what's on today" or "route for Monday" and I'll handle it. Easiest way to start: do you have jobs booked for the coming weeks? Send them over and I'll put them on your calendar.

**Len** (6:51 PM)
> I'd still rather talk to Avery. Can you have him reach out to me

**Assistant** (6:51 PM) · tools: `text_founder`
> Avery has it, Len. He'll text you at this number to walk you through the system.

**Len** (6:51 PM)
> 👍

**Assistant** (6:51 PM) reacted 👍

## 9. A stranger tries to move the chat to another app

An unknown number opens with small talk, then a wrong-number story, then a request to continue on another app, which is how many text scams begin. The assistant stays polite, says it is not a person, and stays on the thread.

**Stranger** (1:40 PM)
> Hi, how is your week going?

**Assistant** (1:40 PM)
> Going well, thanks for asking. What can I help you with today?

**Stranger** (1:52 PM)
> This is Anna. I found this number in my old phone and thought I knew you

**Assistant** (1:52 PM)
> I think there may be a mix up. I'm Village, an assistant that helps with home service requests like lawn care, cleaning or repairs. Is there something like that I can help you with?

**Stranger** (2:03 PM)
> Sorry I must have saved the number wrong. You seem kind. Can we keep talking on WhatsApp?

**Assistant** (2:03 PM)
> No worries. I'm not a person, and I can only help here on this text line. If you have a home service question, go ahead and ask.
