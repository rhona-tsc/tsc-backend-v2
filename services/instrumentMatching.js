// Instrument names are skills, not free-text keywords. In particular a shared
// word ("guitar", "bass", "electric") must not qualify a different instrument.
const genericGuitar = ['guitar', 'guitars', 'guitarist', 'gtr', 'lead guitar', 'lead guitarist', 'rhythm guitar', 'rhythm guitarist'];
const electricGuitar = ['electric guitar', 'electric guitarist'];
const acousticGuitar = ['acoustic guitar', 'acoustic guitarist'];
const classicalGuitar = ['classical guitar', 'classical guitarist', 'nylon string guitar'];
const genericBass = ['bass', 'bassist'];
const bassGuitar = ['bass guitar', 'bass guitarist'];
const electricBass = ['electric bass', 'electric bassist', 'electric bass guitar', 'electric bass guitarist', 'fretless bass'];
const acousticBass = ['acoustic bass', 'acoustic bass guitar', 'acoustic bassist'];
const uprightBass = ['double bass', 'double bassist', 'upright bass', 'upright bassist', 'contrabass'];
const synthBass = ['synth bass', 'synthesizer bass', 'synthesiser bass'];
const genericDrums = ['drum', 'drums', 'drummer', 'drum kit', 'drumkit'];
const acousticDrums = ['acoustic drums', 'acoustic drum kit', 'acoustic drummer'];
const electricDrums = ['electric drums', 'electric drum kit', 'electronic drums', 'electronic drum kit', 'electric drummer', 'electronic drummer', 'e drums'];
const genericKeys = ['keys', 'keys player', 'keyboard', 'keyboards', 'keyboardist', 'keyboard player', 'piano / keys', 'piano/keys'];
const piano = ['piano', 'pianist', 'grand piano', 'upright piano', 'electric piano', 'digital piano'];
const organ = ['organ', 'organist', 'hammond organ'];
const synth = ['synth', 'synths', 'synthesizer', 'synthesiser', 'synthesizers', 'synthesisers'];
const sax = ['sax', 'saxophone', 'saxophonist'];
const saxTypes = ['alto', 'tenor', 'soprano', 'baritone', 'bass'];
const groups = [
  { names: genericGuitar, played: [...genericGuitar, ...electricGuitar, ...acousticGuitar, ...classicalGuitar] },
  { names: electricGuitar, played: [...genericGuitar, ...electricGuitar] },
  { names: acousticGuitar, played: [...genericGuitar, ...acousticGuitar] },
  { names: classicalGuitar, played: [...genericGuitar, ...classicalGuitar] },
  { names: genericBass, played: [...genericBass, ...bassGuitar, ...electricBass, ...acousticBass, ...uprightBass] },
  { names: bassGuitar, played: [...genericBass, ...bassGuitar, ...electricBass, ...acousticBass] },
  { names: electricBass, played: [...genericBass, ...bassGuitar, ...electricBass] },
  { names: acousticBass, played: [...genericBass, ...bassGuitar, ...acousticBass] },
  { names: uprightBass, played: uprightBass },
  { names: synthBass, played: synthBass },
  { names: genericDrums, played: [...genericDrums, ...acousticDrums, ...electricDrums] },
  { names: acousticDrums, played: [...genericDrums, ...acousticDrums] },
  { names: electricDrums, played: [...genericDrums, ...electricDrums] },
  { names: genericKeys, played: [...genericKeys, ...piano, ...organ, ...synth, 'keytar'] },
  { names: piano, played: piano },
  { names: organ, played: organ },
  { names: synth, played: synth },
  { names: sax, played: [...sax, ...saxTypes.flatMap(type => sax.map(name => `${type} ${name}`))] },
  ...saxTypes.map(type => ({ names: sax.map(name => `${type} ${name}`), played: sax.map(name => `${type} ${name}`) })),
  ...[
    ['percussion', 'percussionist'], ['trumpet', 'trumpeter', 'trumpet player'],
    ['trombone', 'trombonist', 'trombone player'], ['violin', 'violinist', 'fiddle', 'fiddler'],
    ['viola', 'violist'], ['cello', 'cellist'], ['flute', 'flautist', 'flutist'],
    ['clarinet', 'clarinettist', 'clarinetist'], ['bassoon', 'bassoonist'], ['oboe', 'oboist'],
    ['harp', 'harpist'], ['banjo', 'banjoist'], ['ukulele', 'ukulelist'], ['mandolin', 'mandolinist'],
    ['cajon', 'cajón'], ['trigger pad', 'trigger pads'], ['spd sx', 'roland spd sx'], ['dj', 'disc jockey'],
  ].map(names => ({ names, played: names })),
];
const normalise = value => String(value || '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const phrase = value => value.split(/\s+/).map(escape).join('[\\s_-]+');

export function instrumentMatchPattern(requested) {
  const wanted = normalise(requested);
  const group = groups.find(g => g.names.includes(wanted));
  // Unknown/custom instruments are literal exact matches, never fuzzy guesses.
  if (!group) return new RegExp(`^\\s*${escape(String(requested || '').trim())}\\s*$`, 'i');
  const names = [...new Set(group.played)].map(phrase).join('|');
  // A profile can explicitly record "Vocalist-Guitarist" as an instrument.
  // This prefix does not infer any additional instrument from a singer's bio.
  const vocalPrefix = '(?:(?:(?:lead|backing|male|female)[\\s_-]+)*(?:vocalist|singer)(?:[\\s_-]+instrumentalist)?[\\s_/-]+)?';
  return new RegExp(`^\\s*${vocalPrefix}(?:${names})\\s*$`, 'i');
}
export const matchesInstrument = (played, requested) => Boolean(String(played || '').trim() && String(requested || '').trim() && instrumentMatchPattern(requested).test(String(played).trim()));
