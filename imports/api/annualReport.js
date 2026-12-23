export const SPECIALIZATION_COLUMNS = [
  ["Anestesiologia", "Cardiochirurgia", "Centro ustioni", "Chirurgia colorettale", "Chirurgia generale", "Chirurgia orale e maxillo-facciale", "Chirurgia ortopedica", "Chirurgia toracica", "Chirurgia traumatologica", "Chirurgia vascolare", "Ematologia", "Gastroenterologia", "Ginecologia", "Ginecologia oncologica", "Medicina d’urgenza", "Medicina interna"],
  ["Medicina ospedaliera", "Medico del travaglio", "Medico notturno", "Nefrologia", "Neonatologia", "Neurochirurgia", "Oncologia", "Ostetricia", "Otorinolaringoiatria e Chirurgia della testa e del collo", "Perinatologia (gravidanze ad alto rischio)", "Pneumologia", "Radiologia interventistica", "Terapia intensiva/Rianimazione", "Trapianti", "Urologia", "Altro"],
];
export const normalizeSpecialization = (value) => String(value || "").replaceAll("'", "’").trim().toLocaleLowerCase("it");

const knownSpecializations = new Set(SPECIALIZATION_COLUMNS.flat());

export const countAnnualReportDoctors = ({ doctors = [], presidentId }) => {
  if (!presidentId) return {};
  const totals = {};
  doctors.filter(doctor => doctor.presidentId === presidentId).forEach(doctor => {
    const specializations = new Set((Array.isArray(doctor.hlc30Specializations) ? doctor.hlc30Specializations : [])
      .filter(name => knownSpecializations.has(name)).map(normalizeSpecialization));
    specializations.forEach(key => { totals[key] = (totals[key] || 0) + 1; });
  });
  return totals;
};

export const refreshAnnualReportDoctors = (report, specializationTotals) => report.sentAt
  ? report
  : { ...report, specializationTotals };
