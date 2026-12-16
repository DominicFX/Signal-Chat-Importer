// Builders for message bodies that go beyond plain text: contact cards and polls.
// Field numbers were taken from a real Signal backup that contains such messages (see tests) and are checked by libsignal.
import { enc } from './protobuf.js';

/** Signal polls hold 2-10 options of at most 100 characters; a question has at most 100 characters. */
export const POLL_LIMITS = { minOptions: 2, maxOptions: 10, maxText: 100 };

/** Can this poll become a native Signal poll without losing information? (No votes: Signal needs to know who voted.) */
export function pollFitsSignal(poll) {
  const L = POLL_LIMITS;
  const o = poll.options ?? [];
  return !!poll.question?.trim() && poll.question.length <= L.maxText
    && o.length >= L.minOptions && o.length <= L.maxOptions
    && o.every((x) => x.text.trim() && x.text.length <= L.maxText && !x.votes);
}

/** ChatItem.poll (field 20): question=1, options=3 [option=1]. */
export function pollBody(poll) {
  return enc.msg(20, [enc.str(1, poll.question.trim()), ...poll.options.map((o) => enc.msg(3, [enc.str(1, o.text.trim())]))]);
}

/** ChatItem.contactMessage (field 12): contact=1 [name=1 {given=1, family=2}, number=3 {value=1, type=2}, email=4 {value=1}, organization=7]. */
export function contactBody(cards) {
  return enc.msg(12, cards.map((c) => enc.msg(1, [
    c.given || c.family ? enc.msg(1, [enc.str(1, c.given), enc.str(2, c.family)]) : null,
    ...c.phones.map((p) => enc.msg(3, [enc.str(1, p.value), enc.uint(2, p.type)])),
    ...c.emails.map((e) => enc.msg(4, [enc.str(1, e)])),
    enc.str(7, c.organization),
  ])));
}

export const isVcardFile = (file) => /\.vcf$/i.test(file ?? '');
