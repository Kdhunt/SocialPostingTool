/** Made-up households. Every name is invented, every address is on the reserved .test domain, every number is 555-01xx. */
export interface MadeUpPerson {
  first: string;
  last: string;
  preferred?: string;
  gender: 'Female' | 'Male';
  /** Age on day 0, with the number of days until the next birthday. */
  age: number;
  birthdayIn: number;
  email?: string;
  phone?: string;
  emailConsent?: 'Grant' | 'Deny';
  phoneConsent?: 'Grant' | 'Deny';
}
export interface MadeUpHousehold {
  name: string;
  address: string;
  city: string;
  people: MadeUpPerson[];
}

const LAST = [
  'Quillfeather',
  'Bramblewick',
  'Thistledown',
  'Marrowby',
  'Puddlesworth',
  'Finchley-Orr',
  'Oakhollow',
  'Tanglewood',
  "O'Mossity",
  'Wrenfield',
  'Copperpot',
  'Larkspurr',
  'Nettlesby',
  'Ferngully',
  'Dapplemere',
  'Hazelnook',
  'Winterbottle',
  'Cloverly',
  'Saltmarch',
  'Peñablanca',
  'Junipero',
  'Rookwhistle',
  'Featherstonehaugh-Bramblethorpe',
  'Ivywright',
];
const WOMEN = [
  'Ada',
  'Beatriz',
  'Clementine',
  'Dorothea',
  'Esperanza',
  'Fern',
  'Greta',
  'Hyacinth',
  'Ione',
  'Juniper',
];
const MEN = [
  'Alder',
  'Barnaby',
  'Cedric',
  'Dashiell',
  'Ephraim',
  'Fitz',
  'Gideon',
  'Horatio',
  'Ignacio',
  'Jasper',
];
const GIRLS = ['Poppy', 'Wren', 'Marigold', 'Tansy'];
const BOYS = ['Rowan', 'Finn', 'Basil', 'Ash'];

let phones = 0;
/** 5550100 to 5550199 are reserved for fiction; the area code keeps them apart. */
function phone(): string {
  phones += 1;
  const n = phones % 97;
  return `(${801 + Math.floor(phones / 97)}) 555-01${String(n + 1).padStart(2, '0')}`;
}

/** `count` households for a ward, always the same ones. */
export function households(ward: string, count: number): MadeUpHousehold[] {
  return Array.from({ length: count }, (_, i) => {
    const last = LAST[(i + ward.length * 5) % LAST.length] as string;
    const slug = last
      .normalize('NFD')
      .replace(/[^A-Za-z]/g, '')
      .toLowerCase();
    const mail = (first: string): string => `${first.toLowerCase()}.${slug}@${ward}.example.test`;
    const mother: MadeUpPerson = {
      first: WOMEN[i % WOMEN.length] as string,
      last,
      gender: 'Female',
      age: 29 + ((i * 7) % 50),
      birthdayIn: 20 + i * 9,
      email: mail(WOMEN[i % WOMEN.length] as string),
      phone: phone(),
      emailConsent: 'Grant',
      phoneConsent: i % 5 === 0 ? 'Deny' : 'Grant',
    };
    const father: MadeUpPerson = {
      first: MEN[i % MEN.length] as string,
      last,
      gender: 'Male',
      age: 31 + ((i * 7) % 50),
      birthdayIn: 33 + i * 8,
      email: mail(MEN[i % MEN.length] as string),
      phone: phone(),
      emailConsent: i % 6 === 3 ? undefined : 'Grant',
      phoneConsent: 'Grant',
    };
    if (i === 1) father.preferred = 'Barney';
    const people = i % 4 === 3 ? [mother] : [mother, father];
    // A seventeen-year-old in the first household turns 18 halfway through; a twelve-year-old and small children elsewhere.
    if (i % 3 === 0)
      people.push({
        first: GIRLS[i % 4] as string,
        last,
        gender: 'Female',
        age: i === 0 ? 17 : 11 + (i % 6),
        birthdayIn: 90,
        email: mail(GIRLS[i % 4] as string),
        emailConsent: 'Grant',
      });
    if (i % 3 === 1)
      people.push({
        first: BOYS[i % 4] as string,
        last,
        gender: 'Male',
        age: 5 + (i % 9),
        birthdayIn: 60,
      });
    return {
      name: `${last} household`,
      address: `${100 + i * 12} N Fictional Way`,
      city: 'Pretendville',
      people,
    };
  });
}

export function bornOn(person: MadeUpPerson, start: Date): string {
  const day = new Date(start.getTime() + person.birthdayIn * 86_400_000);
  day.setUTCFullYear(day.getUTCFullYear() - person.age - 1);
  return day.toISOString().slice(0, 10);
}
