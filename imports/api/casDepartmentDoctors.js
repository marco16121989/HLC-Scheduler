export function casAssignments(value) {
  const rows = Array.isArray(value) ? value : Array.isArray(value?.hospitalAssignments) ? value.hospitalAssignments
    : value?.hospitalId ? [{ hospitalId: value.hospitalId, departmentIds: value.departmentId ? [value.departmentId] : [] }] : [];
  return rows.map(row => ({ hospitalId: row.hospitalId, departmentIds: [...new Set(row.departmentIds || [])].sort() }))
    .sort((a, b) => a.hospitalId.localeCompare(b.hospitalId));
}
export function departmentIdsForCas(assignments, hospitals) {
  const result = new Set();
  for (const assignment of casAssignments(assignments)) {
    const hospital = hospitals.find(item => (item.id || item._id) === assignment.hospitalId);
    for (const department of hospital?.departments || []) {
      if (!assignment.departmentIds.length || assignment.departmentIds.includes(department.id)) result.add(department.id);
    }
  }
  return [...result];
}
export function casDoctorChanges({ casId, previous, next, doctors, hospitals }) {
  const oldDepartments = new Set(departmentIdsForCas(previous, hospitals));
  const newDepartments = new Set(departmentIdsForCas(next, hospitals));
  const add = [], remove = [];
  for (const doctor of doctors) {
    const linked = (doctor.casIds || []).includes(casId);
    const relevant = (doctor.departmentIds || []).some(id => newDepartments.has(id));
    if (relevant && !linked) add.push(doctor.id || doctor._id);
    // Non rimuovere collegamenti esterni ai reparti precedentemente assegnati.
    if (linked && !relevant && (doctor.departmentIds || []).some(id => oldDepartments.has(id))) remove.push(doctor.id || doctor._id);
  }
  return { add, remove };
}

export function doctorCasDepartmentChanges({ previousDepartments, nextDepartments, previousCasIds, selectedCasIds, members, hospitals }) {
  const add = [], remove = [];
  for (const member of members) {
    const departments = new Set(departmentIdsForCas(member, hospitals));
    const wasRelevant = previousDepartments.some(id => departments.has(id));
    const isRelevant = nextDepartments.some(id => departments.has(id));
    const selected = selectedCasIds.includes(member.id);
    const manuallyRemoved = previousCasIds.includes(member.id) && !selected;
    const manuallyAdded = !previousCasIds.includes(member.id) && selected;
    if (isRelevant && !selected && !manuallyRemoved && !member.disabled) add.push(member.id);
    if (wasRelevant && !isRelevant && selected && !manuallyAdded) remove.push(member.id);
  }
  return { add, remove };
}
