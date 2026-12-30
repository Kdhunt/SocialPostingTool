export interface NamedPerson {
  firstName: string;
  lastName: string;
  preferredName: string | null;
}

/**
 * How a person is listed: their preferred first name when they have one, and
 * always the surname, so two people called Bill can be told apart. Some
 * records already hold a whole name in the preferred-name field; those are
 * shown as they are.
 */
export function personDisplayName(person: NamedPerson): string {
  const preferred = person.preferredName?.trim();
  if (!preferred) return `${person.firstName} ${person.lastName}`;
  return preferred.toLowerCase().endsWith(person.lastName.toLowerCase())
    ? preferred
    : `${preferred} ${person.lastName}`;
}
