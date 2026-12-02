function parseDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
  }
  const raw = String(value || '').trim();
  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/);
  const displayMatch = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const year = Number(isoMatch?.[1] || displayMatch?.[3]);
  const month = Number(isoMatch?.[2] || displayMatch?.[2]);
  const day = Number(isoMatch?.[3] || displayMatch?.[1]);
  if (!year || !month || !day) return null;

  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

export function getPassengerAgeError(passenger, travelDate = new Date()) {
  const birthDate = parseDate(passenger?.DOB);
  const referenceDate = parseDate(travelDate);
  if (!birthDate) return 'Enter a valid date of birth.';
  if (!referenceDate) return 'The flight departure date is invalid.';
  if (birthDate > referenceDate) return 'Date of birth cannot be after the flight date.';

  let age = referenceDate.getUTCFullYear() - birthDate.getUTCFullYear();
  const hasHadBirthday =
    referenceDate.getUTCMonth() > birthDate.getUTCMonth() ||
    (referenceDate.getUTCMonth() === birthDate.getUTCMonth() &&
      referenceDate.getUTCDate() >= birthDate.getUTCDate());
  if (!hasHadBirthday) age--;

  switch (passenger?.PassengerType) {
    case 'Adult':
      return age < 12 ? 'Adult passengers must be at least 12 years old on the flight date.' : '';
    case 'Child':
      return age < 2 || age > 12
        ? 'Child passengers must be between 2 and 12 years old on the flight date.'
        : '';
    case 'Infant':
      return age > 2 ? 'Infant passengers must be 2 years old or younger on the flight date.' : '';
    default:
      return 'Select a valid passenger type.';
  }
}
