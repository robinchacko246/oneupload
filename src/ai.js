// AI captions: one Claude call with the photo (or a video frame) and the client's brand notes.
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

export const aiConfigured = () => Boolean(process.env.ANTHROPIC_API_KEY);

const CaptionSchema = z.object({
  caption: z.string(),
  hashtags: z.array(z.string()),
  first_comment: z.string(),
});

const LANGUAGE = {
  mix: 'Mix Malayalam (Malayalam script) and English the way Kerala businesses write on Instagram: a Malayalam line or two, English for product/service words.',
  en: 'English only.',
  ml: 'Malayalam (Malayalam script), keeping brand and product names in English.',
};

const SYSTEM = `You write social media captions for small businesses in Kerala, India, posted on Instagram and Facebook.
Write like the business owner talking to local customers: warm, specific, short. No clichés like "elevate", "unleash", "game-changer", no em dashes.
Only state facts that are in the brand notes or visible in the image. Never invent prices, offers, dates or claims.
The first line must make people stop scrolling. Keep the caption under 120 words, with line breaks and at most 4 emojis.
End with one clear call to action (DM, call, visit) using the contact details from the brand notes when given.
Hashtags: 5 to 10, mixing the brand's own tags with local (town/Kerala) and topic tags, each starting with #.
first_comment: the hashtags as one line (it is posted as the first comment when the user wants a clean caption).`;

let client = null;

// image: { data: base64, mediaType: 'image/jpeg' } or null.
export async function writeCaption({ image, brand = {}, notes = '', language = 'mix', kind = 'post' }) {
  if (!aiConfigured()) throw Object.assign(new Error('AI captions are off: add ANTHROPIC_API_KEY in Vercel settings.'), { status: 400 });
  client ||= new Anthropic();
  const brandLines = [
    brand.name && `Business: ${brand.name}`,
    brand.about && `About: ${brand.about}`,
    brand.phone && `Phone / WhatsApp: ${brand.phone}`,
    brand.website && `Website: ${brand.website}`,
    brand.location && `Location: ${brand.location}`,
    brand.tone && `Tone notes: ${brand.tone}`,
    brand.hashtags && `Brand hashtags to include: ${brand.hashtags}`,
  ].filter(Boolean);
  const text = [
    `Write a caption for this ${kind === 'reel' ? 'Reel (video)' : kind === 'story' ? 'Story' : 'post'}.`,
    `Language: ${LANGUAGE[language] || LANGUAGE.mix}`,
    brandLines.length ? `Brand notes:\n${brandLines.join('\n')}` : 'No brand notes given.',
    notes ? `What this post is about (from the user): ${notes}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const content = [];
  if (image?.data) content.push({ type: 'image', source: { type: 'base64', media_type: image.mediaType || 'image/jpeg', data: image.data } });
  content.push({ type: 'text', text });

  const response = await client.messages.parse({
    model: 'claude-opus-5-5',
    max_tokens: 4000,
    output_config: { effort: 'low', format: zodOutputFormat(CaptionSchema) },
    system: SYSTEM,
    messages: [{ role: 'user', content }],
  });
  if (response.stop_reason === 'refusal') throw Object.assign(new Error('The AI could not write a caption for this one. Try a different photo or notes.'), { status: 400 });
  const out = response.parsed_output;
  if (!out) throw new Error('The AI reply could not be read. Try again.');
  const tags = out.hashtags.map((t) => `#${String(t).replace(/^#+/, '').replace(/\s+/g, '')}`).filter((t) => t.length > 1);
  return { caption: out.caption.trim(), hashtags: tags, firstComment: (out.first_comment || tags.join(' ')).trim() };
}
