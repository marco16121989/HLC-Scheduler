import { PasswordInput } from './PasswordInput.js';
import { casAssignments, casDoctorChanges } from '../../imports/api/casDepartmentDoctors.js';
import { ChangePresidentDialog } from './ChangePresidentDialog.js';
import { getLoginPasswordError, LOGIN_PASSWORD_MESSAGE } from '../../imports/api/loginPassword.js';
import { useEffect, useRef, useState } from "react";
import { Meteor } from "meteor/meteor";
import { formatUserName } from "/imports/utils/formatUserName";
import { confirmAction } from "./ConfirmDialog.js";
import { getPagePermission, roleLabel } from "/imports/constants/pagePermissions";
import { isProtectedPresidentAccount } from "/imports/constants/userProtection";
import { CasRoleBadge, formatCasUserLabel } from "./CasRoleBadge.js";
import { groupPresidentsByRegion } from "../../imports/utils/presidentRegions.js";

const roles = ["Admin", "Presidente", "CAS", "GVP", "SM"];

const CasMultiSelect = ({ options, value, onChange }) => {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const rootRef = useRef(null);
  const selectedIds = Array.isArray(value) ? value : [];
  const selectedOptions = options.filter((option) => selectedIds.includes(option.id));
  const filteredOptions = options.filter((option) =>
    option.username.toLocaleLowerCase("it-IT").includes(search.trim().toLocaleLowerCase("it-IT")),
  );

  useEffect(() => {
    const closeOnOutsideClick = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, []);

  const toggleOption = (optionId) => {
    onChange(selectedIds.includes(optionId)
      ? selectedIds.filter((id) => id !== optionId)
      : [...selectedIds, optionId]);
  };

  return (
    <div className="position-relative" ref={rootRef}>
      <button
        className="form-select text-start h-auto"
        id="user-cas"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        {selectedOptions.length > 0 ? (
          <span className="d-flex flex-wrap gap-1 pe-3">
            {selectedOptions.map((option) => (
              <span className="badge text-bg-primary" key={option.id}>{formatCasUserLabel(option)}</span>
            ))}
          </span>
        ) : <span className="text-secondary">Seleziona uno o più CAS</span>}
      </button>
      {open && (
        <div className="dropdown-menu show w-100 p-2 shadow" style={{ maxHeight: "18rem", overflowY: "auto", zIndex: 1050 }}>
          <input
            className="form-control mb-2"
            type="search"
            placeholder="Cerca CAS..."
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            autoFocus
          />
          {filteredOptions.length === 0 ? (
            <div className="small text-secondary p-2">Nessun CAS trovato.</div>
          ) : filteredOptions.map((option) => (
            <label className="dropdown-item d-flex align-items-center gap-2" key={option.id}>
              <input
                className="form-check-input mt-0"
                type="checkbox"
                checked={selectedIds.includes(option.id)}
                onChange={() => toggleOption(option.id)}
              />
              <span><CasRoleBadge user={option} />{option.username}</span>
            </label>
          ))}
          {selectedIds.length > 0 && (
            <button className="btn btn-link btn-sm px-2 mt-1" type="button" onClick={() => onChange([])}>
              Rimuovi tutte le selezioni
            </button>
          )}
        </div>
      )}
    </div>
  );
};

const getCasIds = (user) => {
  if (user.role !== "GVP") return [];
  if (Array.isArray(user.casIds)) return [...new Set(user.casIds.filter(Boolean))];
  const legacyCasId = user.casId || user.associationId || "";
  return legacyCasId ? [legacyCasId] : [];
};

const getCasId = (user) => getCasIds(user)[0] || "";

const getPresidentId = (user, users) => {
  if (user.role === "Presidente") return user.presidentId || user.id;
  if (user.presidentId) {
    return user.presidentId;
  }

  if (user.role === "CAS") {
    return user.associationId || "";
  }

  if (user.role === "GVP") {
    const casUser = users.find((candidate) => candidate.id === getCasId(user));
    return casUser?.presidentId || casUser?.associationId || "";
  }

  return "";
};

export const getDefaultPresidentId = (role, manager, users) => {
  if (!manager) {
    return "";
  }

  if (manager.role === "Presidente") {
    return manager.presidentId || manager.id;
  }

  if (manager.role === "SM" || (manager.role === "CAS" && ["CAS", "GVP", "SM"].includes(role))) {
    const directPresidentId = manager.presidentId || manager.associationId || "";
    if (directPresidentId) {
      return directPresidentId;
    }

    const matchingPresident = users.find(
      (candidate) => candidate.role === "Presidente" && candidate.id === manager.id,
    );
    if (matchingPresident) {
      return getPresidentId(matchingPresident, users);
    }

    return getPresidentId(manager, users);
  }

  return "";
};

const getHospitalAssignments = (user) =>
  Array.isArray(user.hospitalAssignments)
    ? user.hospitalAssignments
    : user.hospitalId
      ? [{
          hospitalId: user.hospitalId,
          departmentIds: user.departmentId ? [user.departmentId] : [],
        }]
      : [];

const createEmptyForm = (role, manager, users) => {
  const isPresident = manager?.role === "Presidente";
  const isCas = manager?.role === "CAS";
  const isGvp = manager?.role === "GVP";

  return {
    username: "",
    firstName: "",
    lastName: "",
    email: "",
    phone: "",
    password: "",
    role,
    presidentId: getDefaultPresidentId(role, manager, users),
    casId: isCas ? manager.id : isGvp ? getCasId(manager) : "",
    casIds: isCas ? [manager.id] : isGvp ? getCasIds(manager) : [],
    hospitalAssignments: [],
    canInsertCas: false,
    canInsertGvp: false,
    isSecretary: false,
    casMembership: "",
  };
};

export const Users = ({ users, setUsers, hospitals = [], doctors = [], manager = null, managedRole = null }) => {
  const useModalForm = ["CAS", "GVP", "SM"].includes(managedRole);
  const isPresidentManager = manager?.role === "Presidente";
  const isCasManager = manager?.role === "CAS";
  const isGvpManager = manager?.role === "GVP";
  const isServantManager = manager?.role === "SM";
  const isTeamManager = isPresidentManager || isCasManager || isGvpManager || isServantManager;
  const canCreateManagedRole = isPresidentManager ||
    (managedRole === "CAS" && getPagePermission(manager, "cas").edit) ||
    (managedRole === "GVP" && getPagePermission(manager, "gvp").edit) ||
    (managedRole === "SM" && getPagePermission(manager, "sm").edit) ||
    !managedRole;
  const availableRoles = managedRole
    ? [managedRole]
    : isPresidentManager
    ? ["CAS", "GVP", "SM"]
    : isCasManager
      ? ["GVP"]
      : isGvpManager
        ? ["GVP"]
      : manager?.role === "Admin"
        ? ["Presidente"]
        : roles;
  const [form, setForm] = useState(() =>
    createEmptyForm(availableRoles[0], manager, users),
  );
  const [editingId, setEditingId] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const submittingRef = useRef(false);
  const [casFilter, setCasFilter] = useState("all");
  const [hospitalFilter, setHospitalFilter] = useState("all");
  const [departmentFilter, setDepartmentFilter] = useState("all");
  const [mobileFormOpen, setMobileFormOpen] = useState(false);
  const [changePresidentOpen, setChangePresidentOpen] = useState(false);
  const doctorSyncPrevious = useRef(null);
  const formDialogRef = useRef(null);
  const [detailPresidentId, setDetailPresidentId] = useState(null);
  const [presidentSearch, setPresidentSearch] = useState("");
  const [expandedPresidentRegions, setExpandedPresidentRegions] = useState([]);

  useEffect(() => {
    const role = managedRole || availableRoles[0];
    setForm(createEmptyForm(role, manager, users));
    setEditingId(null);
    setError("");
    setCasFilter("all");
    setHospitalFilter("all");
    setDepartmentFilter("all");
    setMobileFormOpen(false);
    setChangePresidentOpen(false);
    setDetailPresidentId(null);
    setPresidentSearch("");
  }, [managedRole, manager?.id]);

  useEffect(() => {
    if (!useModalForm || !mobileFormOpen) return;
    const previousFocus = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const dialog = formDialogRef.current;
    dialog?.querySelector("input:not([readonly])")?.focus();
    const onKeyDown = (event) => {
      // La conferma di associazione dei medici gestisce autonomamente il focus.
      if (document.querySelector(".confirm-dialog-backdrop")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeMobileForm();
      }
      if (event.key !== "Tab") return;
      const controls = [...dialog.querySelectorAll("input, select, button, textarea, a[href], [tabindex]")]
        .filter(element => !element.disabled && element.tabIndex >= 0 && element.getClientRects().length > 0);
      const first = controls[0], last = controls[controls.length - 1];
      if (!first) { event.preventDefault(); return; }
      if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
        event.preventDefault(); first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      if (document.contains(previousFocus)) previousFocus.focus();
    };
  }, [useModalForm, mobileFormOpen]);
  const formHospitalAssignments = Array.isArray(form.hospitalAssignments)
    ? form.hospitalAssignments
    : form.hospitalId
      ? [{
          hospitalId: form.hospitalId,
          departmentIds: form.departmentId ? [form.departmentId] : [],
        }]
      : [];

  const isEditing = editingId !== null;
  const editingUser = users.find((user) => user.id === editingId);
  const isEditingPresident = managedRole === "CAS" && editingUser?.role === "Presidente";
  const isEditingOwnProfile = managedRole === "CAS" && editingUser?.id === manager?.id &&
    ["Presidente", "CAS"].includes(manager?.role);
  const isEditingOwnPresident = managedRole === "CAS" && isPresidentManager &&
    editingUser?.role === "Presidente" && editingUser.id === manager.id;
  const isUsernameReadOnly = isEditing && !isEditingOwnPresident;
  const managerPresidentId = isServantManager ? manager.presidentId : isPresidentManager
    ? manager.presidentId || manager.id
    : isCasManager
      ? getDefaultPresidentId("GVP", manager, users)
      : isGvpManager
        ? getPresidentId(manager, users)
      : "";
  const formPresidentId = isTeamManager
    ? managerPresidentId
    : form.presidentId;
  const availableHospitals = hospitals.filter(
    (hospital) => hospital.presidentId === formPresidentId,
  );
  const presidentCandidates = users.filter(
    (user) => user.role === "Presidente" && user.id !== editingId,
  );
  const casCandidates = users.filter(
    (user) =>
      ["Presidente", "CAS"].includes(user.role) &&
      user.id !== editingId &&
      getPresidentId(user, users) === formPresidentId,
  );

  const organizationUsers = isTeamManager
    ? users.filter((user) =>
        (["Presidente", "CAS", "GVP", "SM"].includes(user.role)) &&
        getPresidentId(user, users) === managerPresidentId)
    : [];
  const visibleUsers = managedRole && isTeamManager
    ? managedRole === "GVP"
      ? organizationUsers
      : [
          users.find((user) => user.role === "Presidente" && getPresidentId(user, users) === managerPresidentId),
          ...organizationUsers.filter((user) => user.role === managedRole),
        ].filter(Boolean)
    : isPresidentManager
    ? users.filter(
        (user) =>
          ["CAS", "GVP", "SM"].includes(user.role) &&
          getPresidentId(user, users) === managerPresidentId,
      )
    : isCasManager
      ? users.filter(
          (user) =>
            user.role === "GVP" &&
            getPresidentId(user, users) === managerPresidentId &&
            (!getCasId(user) || getCasId(user) === manager.id),
        )
      : manager?.role === "Admin"
        ? users.filter((user) => user.role === "Presidente")
        : users;

  const resetForm = () => {
    doctorSyncPrevious.current = null;
    setForm(createEmptyForm(availableRoles[0], manager, users));
    setEditingId(null);
    setError("");
  };

  const closeMobileForm = () => {
    if (submittingRef.current) return;
    resetForm();
    setMobileFormOpen(false);
  };

  const canEditUser = (user) =>
    (isPresidentManager && (user.role !== "Presidente" || (managedRole === "CAS" && user.id === manager.id))) ||
    (isCasManager && getPagePermission(manager, "cas").edit &&
      (user.role === "CAS" || (managedRole === "CAS" && user.role === "Presidente")) && getPresidentId(user, users) === managerPresidentId) ||
    (isCasManager && getPagePermission(manager, "gvp").edit && user.role === "GVP" && getPresidentId(user, users) === managerPresidentId);
  const canEditManagedUser = (user) =>
    canEditUser(user) ||
    (managedRole === "CAS" && isServantManager && user.role === "Presidente" && getPresidentId(user, users) === managerPresidentId && getPagePermission(manager, "cas").edit) ||
    (isGvpManager && getPagePermission(manager, "gvp").edit && user.role === "GVP") ||
    (isServantManager && user.id !== manager.id && getPresidentId(user, users) === managerPresidentId && getPagePermission(manager, ({CAS:"cas",GVP:"gvp",SM:"sm"})[user.role]).edit) ||
    (user.role === "SM" && user.id !== manager.id && getPagePermission(manager,"sm").edit && getPresidentId(user,users) === managerPresidentId);

  const handleChange = (event) => {
    const { name, value } = event.target;

    setForm((current) => {
      if (name === "role") {
        const associations = createEmptyForm(value, manager, users);
        return {
          ...current,
          role: value,
          presidentId: associations.presidentId,
          casId: associations.casId,
        };
      }

      return {
        ...current,
        [name]: value,
        ...(name === "presidentId" ? { casId: "" } : {}),
        ...(name === "presidentId" ? { casIds: [] } : {}),
      };
    });
    setError("");
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (submittingRef.current) return;
    const username = isEditingOwnPresident ? form.username.trim() : isEditing ? form.username : formatUserName(form.username);
    const role = isEditingPresident ? "Presidente" : availableRoles.includes(form.role) ? form.role : availableRoles[0];
    const presidentId = isTeamManager
      ? managerPresidentId || getDefaultPresidentId(role, manager, users)
      : ["CAS", "GVP", "SM"].includes(role)
        ? form.presidentId || getDefaultPresidentId(role, manager, users)
        : "";
    const validPresidentId = (
      (isTeamManager && presidentId === managerPresidentId) ||
      users.some((user) => getPresidentId(user, users) === presidentId && user.role === "Presidente")
    )
      ? presidentId
      : "";
    const requestedCasIds = Array.isArray(form.casIds)
      ? form.casIds
      : form.casId ? [form.casId] : [];
    const validCasIds = role === "GVP"
      ? [...new Set(requestedCasIds)].filter((casId) => users.some(
          (user) => user.id === casId && ["Presidente", "CAS"].includes(user.role) &&
            getPresidentId(user, users) === (manager?.role === "CAS" ? managerPresidentId : validPresidentId),
        ))
      : [];
    const validCasId = validCasIds[0] || "";
    const hospitalAssignments = ["CAS", "GVP"].includes(role) || isEditingPresident
      ? formHospitalAssignments.flatMap((assignment) => {
          const hospital = availableHospitals.find(
            (item) => item.id === assignment.hospitalId,
          );
          if (!hospital) return [];
          const departmentIds = assignment.departmentIds.filter((departmentId) =>
            (hospital.departments || []).some(
              (department) => department.id === departmentId,
            ),
          );
          return [{ hospitalId: hospital.id, departmentIds }];
        })
      : [];
    const firstAssignment = hospitalAssignments[0];

    if (!username) {
      setError("Inserisci un nome utente.");
      return;
    }

    if (["CAS", "SM"].includes(role) && !validPresidentId) {
      setError("Impossibile determinare il presidente del CAS.");
      return;
    }

    if (role === "GVP" && !validPresidentId) {
      const inheritedPresidentId = getDefaultPresidentId(role, manager, users);
      if (!inheritedPresidentId) {
        setError("Impossibile determinare il presidente del CAS.");
        return;
      }
    }

    const isDuplicate = users.some(
      (user) =>
        user.username.toLowerCase() === username.toLowerCase() &&
        user.id !== editingId,
    );

    if (isDuplicate) {
      setError("Il nome utente esiste gia.");
      return;
    }

    if (!isEditing && !form.password) {
      setError("Inserisci una password.");
      return;
    }

    if (form.password && (form.password !== "1234" || isEditingOwnProfile)) {
      const passwordError = getLoginPasswordError(form.password);
      if (passwordError) { setError(passwordError); return; }
    }

    const resolvedPresidentId = role === "GVP" && !validPresidentId
      ? getDefaultPresidentId(role, manager, users)
      : validPresidentId;
    const updatedUser = {
      username,
      ...(["CAS", "GVP", "SM"].includes(role) ? {
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        email: form.email.trim().toLowerCase(),
        phone: form.phone.trim(),
      } : {}),
      role,
      presidentId: resolvedPresidentId,
      casId: validCasId,
      casIds: validCasIds,
      hospitalAssignments,
      hospitalId: firstAssignment?.hospitalId || "",
      departmentId: firstAssignment?.departmentIds[0] || "",
      associationId: role === "CAS" ? resolvedPresidentId : validCasId,
      canInsertCas: role === "CAS"
        ? isPresidentManager
          ? Boolean(form.canInsertCas)
          : Boolean(editingUser?.canInsertCas)
        : false,
      canInsertGvp: role === "CAS"
        ? isPresidentManager
          ? Boolean(form.canInsertGvp)
          : Boolean(editingUser?.canInsertGvp)
        : false,
      isSecretary: role === "CAS" ? Boolean(form.isSecretary) : false,
      casMembership: role === "Presidente" ? form.casMembership.trim() : "",
      ...(role === "GVP" ? {
        canInsertGvp: (isPresidentManager || isCasManager)
          ? Boolean(form.canInsertGvp)
          : Boolean(editingUser?.canInsertGvp),
      } : {}),
    };

    submittingRef.current = true;
    setSaving(true);
    let savedUserId = editingId;
    let userSaved = false;
    try {
      const previousAssignments = doctorSyncPrevious.current || casAssignments(editingUser);
      const changes = casDoctorChanges({ casId: editingId, previous: previousAssignments, next: hospitalAssignments,
        doctors: doctors.filter(doctor => doctor.presidentId === (isEditingPresident ? getPresidentId(editingUser, users) : resolvedPresidentId)), hospitals: availableHospitals });
      const casName = [form.lastName, form.firstName].filter(Boolean).join(' ').trim() || username;
      const doctorLinks = ids => ids.map(id => {
        const doctor = doctors.find(item => item.id === id);
        return `${[doctor?.lastName, doctor?.firstName].filter(Boolean).join(' ') || 'Medico senza nominativo'} → CAS ${casName}`;
      }).sort((a, b) => a.localeCompare(b, 'it-IT'));
      const associateDoctors = (role === "CAS" || isEditingPresident) && await confirmAction(
        "",
        { title: "Aggiorna i medici del membro CAS", confirmLabel: "Sì, aggiorna i medici", cancelLabel: "No, salva solo i reparti", tone: "primary",
          details: [{ title: 'Collegamenti da aggiungere', items: doctorLinks(changes.add) }, { title: 'Collegamenti da rimuovere', items: doctorLinks(changes.remove) }] },
      );
      if (isEditingOwnProfile) {
        await Meteor.callAsync("hlc.updateMyProfile", {
          username,
          firstName: form.firstName,
          lastName: form.lastName,
          email: form.email,
          emailNotifications: Boolean(editingUser.emailNotifications),
          phone: form.phone,
          password: form.password,
          hospitalAssignments,
        });
      } else if (isEditingPresident) {
        await Meteor.callAsync("hlc.updateCasPresidentDetails", editingId, {
          firstName: form.firstName,
          lastName: form.lastName,
          email: form.email,
          phone: form.phone,
          hospitalAssignments,
        });
      } else if (isEditing) {
        if (role === "CAS") {
          await Meteor.callAsync("hlc.updateCasHospitalAssignments", editingId, hospitalAssignments);
        }
        await setUsers((current) =>
          current.map((user) => {
            if (user.id === editingId) {
              return {
                ...user,
                ...updatedUser,
                ...(form.password ? { password: form.password } : {}),
              };
            }

            if (
              editingUser?.role === "CAS" &&
              user.role === "GVP" &&
              getCasIds(user).includes(editingId)
            ) {
              return role === "CAS"
                ? {
                    ...user,
                    presidentId: validPresidentId,
                    casId: editingId,
                    casIds: [...new Set([...getCasIds(user).filter((id) => id !== editingId), editingId])],
                    associationId: editingId,
                  }
                : {
                    ...user,
                    casId: getCasIds(user).filter((id) => id !== editingId)[0] || "",
                    casIds: getCasIds(user).filter((id) => id !== editingId),
                    associationId: getCasIds(user).filter((id) => id !== editingId)[0] || "",
                  };
            }

            return user;
          }),
        );
      } else {
        const temporaryId = crypto.randomUUID();
        const result = await setUsers((current) => [
          ...current,
          {
            id: temporaryId,
            ...updatedUser,
            password: form.password,
          },
        ]);
        savedUserId = result?.createdUsers?.find(item => item.temporaryId === temporaryId)?.id;
      }
      userSaved = true;
      if (associateDoctors) {
        if (!savedUserId) throw new Error("Riapri la scheda del membro CAS per associare i medici.");
        if (!isEditing) {
          setEditingId(savedUserId);
          setForm(current => ({ ...current, password: "" }));
        }
        doctorSyncPrevious.current = [...previousAssignments, ...casAssignments(hospitalAssignments)];
        await Meteor.callAsync("hlc.assignDoctorsFromCasDepartments", savedUserId, { previousAssignments, expectedAssignments: casAssignments(hospitalAssignments) });
      }

      resetForm();
      setMobileFormOpen(false);
    } catch (methodError) {
      const message = methodError.reason || methodError.message || "Impossibile salvare l'utente.";
      setError(userSaved ? "Utente salvato. Associazione dei medici non completata: " + message : message);
    } finally {
      submittingRef.current = false;
      setSaving(false);
    }
  };

  const handleEdit = (user) => {
    if (submittingRef.current) return;
    if (managedRole === "CAS" && !canEditManagedUser(user)) return;
    if (isTeamManager && !visibleUsers.some((item) => item.id === user.id)) {
      return;
    }

    setEditingId(user.id);
    doctorSyncPrevious.current = casAssignments(user);
    setForm({
      username: user.username,
      firstName: user.firstName || "",
      lastName: user.lastName || "",
      email: user.email || "",
      phone: user.phone || "",
      password: "",
      role: managedRole === "CAS" && user.role === "Presidente"
        ? "Presidente" : availableRoles.includes(user.role) ? user.role : availableRoles[0],
      presidentId: getPresidentId(user, users),
      casId: getCasId(user),
      casIds: getCasIds(user),
      hospitalAssignments: getHospitalAssignments(user),
      canInsertCas: Boolean(user.canInsertCas),
      canInsertGvp: Boolean(user.canInsertGvp),
      isSecretary: Boolean(user.isSecretary),
      casMembership: user.casMembership || "",
    });
    setError("");
    setMobileFormOpen(true);
  };

  const toggleHospital = (hospitalId) => {
    setForm((current) => {
      const currentAssignments = getHospitalAssignments(current);
      const selected = currentAssignments.some(
        (assignment) => assignment.hospitalId === hospitalId,
      );
      return {
        ...current,
        hospitalAssignments: selected
          ? currentAssignments.filter(
              (assignment) => assignment.hospitalId !== hospitalId,
            )
          : [...currentAssignments, { hospitalId, departmentIds: [] }],
      };
    });
    setError("");
  };

  const toggleDepartment = (hospitalId, departmentId) => {
    setForm((current) => ({
      ...current,
      hospitalAssignments: getHospitalAssignments(current).map((assignment) => {
        if (assignment.hospitalId !== hospitalId) return assignment;
        const selected = assignment.departmentIds.includes(departmentId);
        return {
          ...assignment,
          departmentIds: selected
            ? assignment.departmentIds.filter((id) => id !== departmentId)
            : [...assignment.departmentIds, departmentId],
        };
      }),
    }));
    setError("");
  };

  const handleDelete = async (user) => {
    if (submittingRef.current) return;
    if (isProtectedPresidentAccount(user)) return;
    const canDelete =
      manager?.role === "Admin" ||
      (isTeamManager && visibleUsers.some((item) => item.id === user.id));

    if (!canDelete || user.id === manager?.id) {
      return;
    }

    const userIdsToDelete = new Set([user.id]);

    if (user.role === "Presidente") {
      users
        .filter((candidate) => getPresidentId(candidate, users) === user.id)
        .forEach((candidate) => userIdsToDelete.add(candidate.id));
    }

    if (user.role === "CAS") {
      users
        .filter(
          (candidate) =>
            candidate.role === "GVP" && getCasIds(candidate).includes(user.id),
        )
        .forEach((candidate) => userIdsToDelete.add(candidate.id));
    }

    const descendantCount = userIdsToDelete.size - 1;
    const message =
      descendantCount > 0
        ? `Eliminare ${user.username} e ${descendantCount} utenti collegati?`
        : `Eliminare l'utente ${user.username}?`;

    if (!await confirmAction(message)) {
      return;
    }

    try {
      await setUsers((current) =>
        current.filter((item) => !userIdsToDelete.has(item.id)),
      );
    } catch (methodError) {
      setError(methodError.reason || methodError.message || "Impossibile eliminare l'utente.");
      return;
    }
    resetForm();
    setMobileFormOpen(false);
  };

  const togglePresidentActive = async (user) => {
    const willActivate = Boolean(user.disabled);
    const action = willActivate ? "riattivare" : "disattivare";
    if (!await confirmAction(`Vuoi ${action} ${user.username} e tutti i suoi CAS e GVP?`, { title: "Conferma operazione", confirmLabel: willActivate ? "Riattiva" : "Disattiva", tone: willActivate ? "primary" : "danger" })) return;
    Meteor.call("hlc.setPresidentActive", user.id, willActivate, (methodError) => {
      if (methodError) globalThis.alert(methodError.reason || "Impossibile aggiornare lo stato.");
    });
  };

  const openPresidentDetails = (user) => {
    if (manager?.role === "Admin") {
      setDetailPresidentId(user.id);
    }
  };

  const toggleManagedUserActive = async (user) => {
    const willActivate = Boolean(user.disabled);
    if (!await confirmAction(`Vuoi ${willActivate ? "riattivare" : "disattivare"} ${user.username}?`, { title: "Conferma operazione", confirmLabel: willActivate ? "Riattiva" : "Disattiva", tone: willActivate ? "primary" : "danger" })) return;
    Meteor.call("hlc.setManagedUserActive", user.id, willActivate, (methodError) => {
      if (methodError) globalThis.alert(methodError.reason || "Impossibile aggiornare lo stato.");
    });
  };

  const getAssociationLabel = (user) => {
    const president = users.find(
      (candidate) => candidate.id === getPresidentId(user, users),
    );

    if (["CAS", "SM"].includes(user.role)) {
      return president?.username || "";
    }

    if (user.role === "GVP") {
      return users
        .filter((candidate) => getCasIds(user).includes(candidate.id))
        .map((candidate) => candidate.username)
        .join(", ");
    }

    return null;
  };

  const getHospitalLabels = (user) =>
    ["Presidente", "CAS", "GVP"].includes(user.role)
      ? getHospitalAssignments(user).flatMap((assignment) => {
          const hospital = hospitals.find(
            (candidate) => candidate.id === assignment.hospitalId,
          );
          if (!hospital) return [];
          const departments = (hospital.departments || []).filter((department) =>
            assignment.departmentIds.includes(department.id),
          ).sort((first, second) => (first.name || "").localeCompare(second.name || "", "it-IT"));
          return departments.length > 0
            ? departments.map((department) => `${hospital.name} / ${department.name}`)
            : [`${hospital.name} / Intero ospedale`];
        })
      : [];

  const orderedUsers = [];
  const addedUserIds = new Set();
  const addUser = (user) => {
    if (user && !addedUserIds.has(user.id)) {
      orderedUsers.push(user);
      addedUserIds.add(user.id);
    }
  };

  const presidents = users.filter((user) => user.role === "Presidente");
  if (managedRole === "GVP") {
    visibleUsers
      .filter((user) => ["Presidente", "CAS"].includes(user.role))
      .forEach((casUser) => {
        addUser(casUser);
        visibleUsers
          .filter((user) => user.role === "GVP" && getCasIds(user).includes(casUser.id))
          .forEach((user) => {
            orderedUsers.push({ ...user, _rowKey: `${casUser.id}-${user.id}` });
            addedUserIds.add(user.id);
          });
      });
    visibleUsers
      .filter((user) => user.role === "GVP" && !getCasId(user))
      .forEach((user) => {
        orderedUsers.push({ ...user, _rowKey: `free-${user.id}` });
        addedUserIds.add(user.id);
      });
  }
  presidents.forEach((president) => {
    if (visibleUsers.some((user) => user.id === president.id)) {
      addUser(president);
    }

    const casUsers = visibleUsers.filter(
      (user) =>
        ["Presidente", "CAS"].includes(user.role) && getPresidentId(user, users) === getPresidentId(president, users),
    );
    casUsers.forEach((casUser) => {
      addUser(casUser);
      visibleUsers
        .filter(
          (user) => user.role === "GVP" && getCasIds(user).includes(casUser.id),
        )
        .forEach(addUser);
    });

    visibleUsers
      .filter(
        (user) =>
          user.role === "GVP" &&
          getPresidentId(user, users) === getPresidentId(president, users) &&
          !getCasId(user),
      )
      .forEach(addUser);
  });
  visibleUsers.filter((user) => !addedUserIds.has(user.id)).forEach(addUser);

  const canFilterTeam = isPresidentManager || isCasManager;
  const filterPresidentId = isTeamManager ? managerPresidentId : "";
  const filterCasUsers = users.filter(
    (user) =>
      ["Presidente", "CAS"].includes(user.role) &&
      (!filterPresidentId || getPresidentId(user, users) === filterPresidentId),
  );
  const selectedFilterCas = filterCasUsers.find((user) => user.id === casFilter);
  const filterableOrderedUsers = managedRole === "SM" ? visibleUsers.filter(user => user.role === "SM").sort((a,b) => a.username.localeCompare(b.username,"it")) : managedRole === "GVP"
    ? visibleUsers
        .filter((user) => user.role === "GVP")
        .sort((first, second) => first.username.localeCompare(second.username, "it-IT"))
    : managedRole === "CAS"
      ? [...orderedUsers].sort((first, second) => first.username.localeCompare(second.username, "it-IT"))
      : manager?.role === "Admin"
        ? [...orderedUsers].sort((first, second) => (first.username || "").localeCompare(second.username || "", "it-IT", { sensitivity: "base" }))
        : orderedUsers;
  const casFilteredOrderedUsers = !canFilterTeam || casFilter === "all"
    ? filterableOrderedUsers
    : manager?.role === "Admin"
      ? filterableOrderedUsers.filter((user) => {
          const matchesCas = !selectedFilterCas ||
            getPresidentId(selectedFilterCas, users) === user.id;
          return matchesCas;
        })
      : filterableOrderedUsers.filter((user) => {
          if (["Presidente", "CAS"].includes(user.role)) {
            return casFilter !== "all" && user.id === casFilter;
          }
          if (user.role !== "GVP") return false;
          return casFilter === "none" ? getCasIds(user).length === 0 : getCasIds(user).includes(casFilter);
        });
  const filterHospital = availableHospitals.find((hospital) => hospital.id === hospitalFilter);
  const filterDepartments = hospitalFilter === "all"
    ? availableHospitals.flatMap((hospital) => (hospital.departments || []).map((department) => ({ ...department, hospitalId: hospital.id, hospitalName: hospital.name })))
    : (filterHospital?.departments || []).map((department) => ({ ...department, hospitalId: filterHospital.id, hospitalName: filterHospital.name }));
  const filteredOrderedUsers = !["CAS", "GVP"].includes(managedRole)
    ? casFilteredOrderedUsers.filter((user) => manager?.role !== "Admin" ||
        [user.username, user.casMembership].some((value) => (value || "").toLocaleLowerCase("it-IT").includes(presidentSearch.trim().toLocaleLowerCase("it-IT"))))
    : casFilteredOrderedUsers.filter((user) => {
        const assignments = getHospitalAssignments(user);
        const matchesHospital = hospitalFilter === "all" || assignments.some((assignment) => assignment.hospitalId === hospitalFilter);
        const selectedDepartment = filterDepartments.find((department) => department.id === departmentFilter);
        const matchesDepartment = departmentFilter === "all" || assignments.some((assignment) =>
          assignment.hospitalId === selectedDepartment?.hospitalId && (
            !assignment.departmentIds?.length || assignment.departmentIds.includes(departmentFilter)
          ),
        );
        return matchesHospital && matchesDepartment;
      });

  const displayRows = manager?.role === "Admin"
    ? groupPresidentsByRegion(filteredOrderedUsers, { includeAllRegions: true }).flatMap(({ region, users: presidents }) => [
        { _regionHeading: true, region, count: presidents.length },
        ...(expandedPresidentRegions.includes(region)
          ? presidents.length ? presidents : [{ _emptyRegion: true, region }]
          : []),
      ])
    : filteredOrderedUsers;

  return (
    <>
      <div className="app-content-header">
        <div className="container-fluid">
          <div className="d-flex align-items-center justify-content-between gap-3">
            <div>
              <h1 className="mb-1">
                {managedRole
                  ? managedRole === "SM" ? "Servitori di ministero" : managedRole
                  : isPresidentManager
                  ? "La mia squadra"
                  : isCasManager
                    ? "GVP assegnati e liberi"
                    : manager?.role === "Admin"
                      ? "Presidenti"
                      : "Utenti"}
              </h1>
              <p className="text-secondary mb-0">Gestisci gli utenti, i ruoli e le assegnazioni della squadra.</p>
            </div>
            <div className="d-flex align-items-center gap-2">
            {managedRole === "CAS" && isPresidentManager && <button className="btn btn-outline-primary" type="button" disabled={saving} onClick={() => setChangePresidentOpen(true)}>Cambia presidente</button>}
            {canCreateManagedRole && (
              <button
                className={`btn btn-primary ${useModalForm ? "users-modal-insert" : "users-mobile-insert"}`}
                aria-label={useModalForm ? `Inserisci ${roleLabel(managedRole)}` : undefined}
                title={useModalForm ? `Inserisci ${roleLabel(managedRole)}` : undefined}
                disabled={saving}
                type="button"
                onClick={() => {
                  resetForm();
                  setMobileFormOpen(true);
                }}
              >
                {useModalForm ? <svg aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" /></svg> : "Inserisci"}
              </button>
            )}
            </div>
          </div>
        </div>
      </div>

      <div className="app-content">
        <div className="container-fluid">
          <div className={`row g-3${useModalForm ? " users-modal-layout" : ""}`}>
            {canCreateManagedRole && <>
              {mobileFormOpen && (
                <button
                  className="users-mobile-modal-backdrop"
                  type="button"
                  aria-label="Chiudi finestra"
                  onClick={closeMobileForm}
                />
              )}
              <div className={`col-12 col-lg-5 users-form-column ${mobileFormOpen ? "is-mobile-open" : ""}`} onMouseDown={useModalForm ? (event) => { if (event.target === event.currentTarget) closeMobileForm(); } : undefined}>
              <section className="card users-form-card" ref={formDialogRef} role={mobileFormOpen ? "dialog" : undefined} aria-modal={mobileFormOpen ? "true" : undefined} aria-labelledby="users-form-title">
                <div className="card-header users-form-header">
                  <h2 className="card-title" id="users-form-title">
                    {managedRole
                      ? `${isEditing ? "Modifica" : "Inserisci"} ${roleLabel(isEditingPresident ? "Presidente" : managedRole)}`
                      : isEditing ? "Modifica utente" : "Inserisci utente"}
                  </h2>
                  <button
                    className="btn-close users-mobile-modal-close"
                    type="button"
                    aria-label="Chiudi"
                    onClick={closeMobileForm}
                  />
                </div>
                <form onSubmit={handleSubmit} aria-busy={saving}>
                  <fieldset disabled={saving} className="border-0 p-0 m-0">
                  <div className="card-body">
                    {error && (
                      <div className="alert alert-danger py-2" role="alert">
                        {error}
                      </div>
                    )}

                    {form.role === "SM" && !isEditing && <div className="alert alert-info py-2">Il nuovo servitore di ministero non avrà alcun permesso. Dopo la creazione, abilita le sezioni amministrative dalla pagina Permessi.</div>}
                    <div className="mb-3">
                      <label className="form-label" htmlFor="user-username">
                        Nome utente
                      </label>
                      <input
                        className={`form-control${isUsernameReadOnly ? " bg-body-secondary" : ""}`}
                        id="user-username"
                        readOnly={isUsernameReadOnly}
                        name="username"
                        type="text"
                        value={form.username}
                        onChange={isUsernameReadOnly ? undefined : handleChange}
                        autoComplete="username"
                        required
                      />
                      {isUsernameReadOnly && <small className="text-secondary">Il nome utente non è modificabile.</small>}
                    </div>

                    {(["CAS", "GVP", "SM"].includes(form.role) || isEditingPresident) && <>
                      {[["firstName", "Nome", "text", "given-name"], ["lastName", "Cognome", "text", "family-name"], ["email", "Email", "email", "email"], ["phone", "Telefono", "tel", "tel"]].map(([name, label, type, autoComplete]) => <div className="mb-3" key={name}>
                        <label className="form-label" htmlFor={`user-${name}`}>{label}</label>
                        <input className="form-control" id={`user-${name}`} name={name} type={type} autoComplete={autoComplete} value={form[name]} onChange={handleChange} />
                      </div>)}
                    </>}

                    {!managedRole && (
                      <div className="mb-3">
                        <label className="form-label" htmlFor="user-role">Ruolo</label>
                        <select
                          className="form-select"
                          id="user-role"
                          name="role"
                          value={form.role}
                          onChange={handleChange}
                          required
                        >
                          {availableRoles.map((role) => (
                            <option key={role} value={role}>{roleLabel(role)}</option>
                          ))}
                        </select>
                      </div>
                    )}

                    {form.role === "Presidente" && !isEditingPresident && (
                      <div className="mb-3">
                        <label className="form-label" htmlFor="user-cas-membership">CAS di appartenenza</label>
                        <input
                          className="form-control"
                          id="user-cas-membership"
                          name="casMembership"
                          type="text"
                          value={form.casMembership || ""}
                          onChange={handleChange}
                          placeholder="Inserisci il CAS di appartenenza"
                        />
                      </div>
                    )}

                    {!isTeamManager &&
                      (form.role === "CAS" || form.role === "GVP") && (
                        <div className="mb-3">
                          <label className="form-label" htmlFor="user-president">
                            Presidente
                          </label>
                          <select
                            className="form-select"
                            id="user-president"
                            name="presidentId"
                            value={form.presidentId}
                            onChange={handleChange}
                            required
                          >
                            <option value="">Seleziona Presidente</option>
                            {presidentCandidates.map((president) => (
                              <option key={president.id} value={getPresidentId(president, users)}>
                                {president.username}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                    {form.role === "GVP" && (
                      <div className="mb-3">
                        <label className="form-label" htmlFor="user-cas">
                          CAS associato
                        </label>
                        <CasMultiSelect
                          options={casCandidates.map((casUser) => ({
                            ...casUser,
                            username: casUser.id === manager?.id ? `${casUser.username} (io)` : casUser.username,
                          }))}
                          value={form.casIds}
                          onChange={(casIds) => setForm((current) => ({ ...current, casIds }))}
                        />
                        <div className="form-text">Puoi selezionare più CAS. Non selezionarne alcuno per lasciare il GVP libero.</div>
                      </div>
                    )}

                    {(["CAS", "GVP"].includes(form.role) || isEditingPresident) && (
                      <fieldset className="mb-3">
                        <legend className="form-label">Ospedali e reparti associati</legend>
                        {availableHospitals.length === 0 ? (
                          <p className="text-secondary small mb-0">
                            Nessun ospedale disponibile.
                          </p>
                        ) : (
                          <div className="profile-hospitals">
                            {availableHospitals.map((hospital) => {
                              const assignment = formHospitalAssignments.find(
                                (item) => item.hospitalId === hospital.id,
                              );
                              return (
                                <article className={`profile-hospital ${assignment ? "selected" : ""}`} key={hospital.id}>
                                  <label className="form-check profile-hospital-title">
                                    <input className="form-check-input" type="checkbox" checked={Boolean(assignment)} onChange={() => toggleHospital(hospital.id)} />
                                    <span className="form-check-label"><strong>{hospital.name}</strong></span>
                                  </label>
                                  {assignment && (hospital.departments || []).length > 0 && (
                                    <div className="profile-departments">
                                      {[...hospital.departments].sort((first, second) => (first.name || "").localeCompare(second.name || "", "it-IT")).map((department) => (
                                        <label className="form-check" key={department.id}>
                                          <input className="form-check-input" type="checkbox" checked={assignment.departmentIds.includes(department.id)} onChange={() => toggleDepartment(hospital.id, department.id)} />
                                          <span className="form-check-label">{department.name}</span>
                                        </label>
                                      ))}
                                    </div>
                                  )}
                                </article>
                              );
                            })}
                          </div>
                        )}
                        <div className="form-text">
                          Se non selezioni reparti, il {form.role} viene associato all'intero ospedale.
                        </div>
                      </fieldset>
                    )}

                    {form.role === "CAS" && isPresidentManager && (
                      <div className="mb-3">
                        <div className="form-check form-switch mb-3">
                          <input
                            className="form-check-input"
                            id="user-is-secretary"
                            type="checkbox"
                            checked={Boolean(form.isSecretary)}
                            onChange={(event) => setForm((current) => ({
                              ...current,
                              isSecretary: event.target.checked,
                            }))}
                          />
                          <label className="form-check-label" htmlFor="user-is-secretary">
                            Segretario
                          </label>
                        </div>
                      </div>
                    )}


                    {(!isEditingPresident || isEditingOwnProfile) && <div className="mb-0">
                      <label className="form-label" htmlFor="user-password">
                        Password
                      </label>
                      <PasswordInput
                        className="form-control"
                        id="user-password"
                        name="password"
                        type="password"
                        value={form.password}
                        onChange={handleChange}
                        autoComplete="new-password"
                        required={!isEditing}
                      />
                      <div className="form-text">{LOGIN_PASSWORD_MESSAGE}{!isEditingOwnProfile && " Puoi assegnare 1234 come password temporanea da cambiare al primo accesso."}</div>
                      {isEditing && (
                        <div className="form-text">
                          Lascia vuoto per mantenere la password attuale.
                        </div>
                      )}
                    </div>}
                  </div>

                  <div className="card-footer d-flex align-items-center gap-2">
                    {isEditing && editingUser && editingUser.id !== manager?.id && !isProtectedPresidentAccount(editingUser) && (
                      <button
                        className="btn btn-outline-danger me-auto"
                        type="button"
                        disabled={editingUser.id === manager?.id}
                        onClick={() => handleDelete(editingUser)}
                      >
                        Elimina
                      </button>
                    )}
                    {(isEditing || useModalForm) && (
                      <button
                        className="btn btn-outline-secondary"
                        type="button"
                        onClick={closeMobileForm}
                      >
                        Annulla
                      </button>
                    )}
                    <button className="btn btn-primary" type="submit" disabled={saving}>
                      {saving ? "Salvataggio…" : isEditing ? "Salva modifiche" : "Inserisci"}
                    </button>
                  </div>
                  </fieldset>
                </form>
              </section>
            </div></>}

            <div className={canCreateManagedRole && !useModalForm ? "col-12 col-lg-7" : "col-12"}>
              <section className="card">
                <div className="card-header">
                  <h2 className="card-title">
                    {manager?.role === "Admin" ? "Elenco presidenti" : managedRole ? `Elenco ${managedRole === "SM" ? "servitori di ministero" : managedRole}` : "Elenco utenti"}
                  </h2>
                </div>
                <div className="card-body p-0">
                  {manager?.role === "Admin" && <div className="p-3 border-bottom">
                    <label className="form-label" htmlFor="users-president-search">Cerca presidente per nome utente o città del CAS</label>
                    <input className="form-control" id="users-president-search" type="search" placeholder="Scrivi il nome utente o la città…" value={presidentSearch} onChange={(event) => setPresidentSearch(event.target.value)} />
                  </div>}
                  {canFilterTeam && managedRole !== "SM" && (
                    <div className="row g-3 p-3 border-bottom">
                      {managedRole !== "CAS" && <div className="col-12 col-md-6 col-xl-4">
                        <label className="form-label" htmlFor="users-cas-filter">Filtra per CAS</label>
                        <select
                          className="form-select"
                          id="users-cas-filter"
                          value={casFilter}
                          onChange={(event) => setCasFilter(event.target.value)}
                        >
                          <option value="all">{managedRole === "GVP" ? "Tutti i GVP" : "Tutti i CAS"}</option>
                          {managedRole === "GVP" && <option value="none">GVP non associati</option>}
                          {filterCasUsers.map((casUser) => (
                            <option key={casUser.id} value={casUser.id}>{formatCasUserLabel(casUser)}</option>
                          ))}
                        </select>
                      </div>}
                      {["CAS", "GVP"].includes(managedRole) && <>
                        <div className="col-12 col-md-6 col-xl-4">
                          <label className="form-label" htmlFor="users-hospital-filter">Filtra per ospedale</label>
                          <select className="form-select" id="users-hospital-filter" value={hospitalFilter} onChange={(event) => { setHospitalFilter(event.target.value); setDepartmentFilter("all"); }}>
                            <option value="all">Tutti gli ospedali</option>
                            {availableHospitals.map((hospital) => <option key={hospital.id} value={hospital.id}>{hospital.name}</option>)}
                          </select>
                        </div>
                        <div className="col-12 col-md-6 col-xl-4">
                          <label className="form-label" htmlFor="users-department-filter">Filtra per reparto</label>
                          <select className="form-select" id="users-department-filter" value={departmentFilter} onChange={(event) => setDepartmentFilter(event.target.value)}>
                            <option value="all">Tutti i reparti</option>
                            {filterDepartments.map((department) => <option key={`${department.hospitalId}:${department.id}`} value={department.id}>{department.name} — {department.hospitalName}</option>)}
                          </select>
                        </div>
                      </>}
                    </div>
                  )}
                  <div className="table-responsive">
                    <table className={`table table-hover align-middle mb-0 mobile-card-table ${manager?.role === "Admin" ? "admin-presidents-table" : managedRole === "CAS" ? "cas-list-table" : managedRole === "GVP" ? "gvp-list-table" : ""}`}>
                      <thead>
                        {manager?.role === "Admin" ? (
                        <tr>
                          <th>Presidente</th>
                          <th>CAS di appartenenza</th>
                          <th>Numero CAS</th>
                          <th>Numero GVP</th>
                          <th className="text-end">Azioni</th>
                        </tr>
                        ) : (
                        <tr>
                          <th className="user-name-column">Nome utente</th>
                          {managedRole === "SM" && <th>Email</th>}
                          {["CAS", "GVP", "SM"].includes(managedRole) && <th>Telefono</th>}
                          {!managedRole && <th>Ruolo</th>}
                          {!["CAS", "SM"].includes(managedRole) && <th className="text-nowrap">Associato a</th>}
                          {managedRole !== "SM" && <th>Sede</th>}
                          {managedRole === "CAS" && <th>Medici assegnati</th>}
                          {!managedRole && <th>Password</th>}
                          <th className="text-end">Azioni</th>
                        </tr>
                        )}
                      </thead>
                      <tbody>
                        {displayRows.length === 0 ? (
                          <tr>
                            <td className="text-center text-secondary py-4" colSpan={managedRole === "SM" ? 4 : manager?.role === "Admin" || managedRole ? 5 : 6}>
                              {manager?.role === "Admin" && presidentSearch.trim()
                                ? "Nessun presidente corrisponde al nome utente o alla città cercati."
                                : casFilter !== "all" || hospitalFilter !== "all" || departmentFilter !== "all"
                                ? "Nessun utente corrisponde ai filtri selezionati."
                                : manager?.role === "Admin"
                                  ? "Nessun presidente inserito."
                                  : "Nessun utente inserito."}
                            </td>
                          </tr>
                        ) : (
                          displayRows.map((user) => {
                            if (user._regionHeading) return <tr className="admin-president-region" key={`region:${user.region}`}>
                              <th colSpan={5} scope="rowgroup">
                                <button className="admin-president-region-toggle" type="button" aria-expanded={expandedPresidentRegions.includes(user.region)}
                                  onClick={() => setExpandedPresidentRegions((current) => current.includes(user.region)
                                    ? current.filter((region) => region !== user.region) : [...current, user.region])}>
                                  <span aria-hidden="true">{expandedPresidentRegions.includes(user.region) ? "▾" : "▸"}</span>
                                  <span>{user.region}</span><span className="badge text-bg-secondary ms-auto">{user.count}</span>
                                </button>
                              </th>
                            </tr>;
                            if (user._emptyRegion) return <tr className="admin-president-region-empty" key={`empty-region:${user.region}`}>
                              <td colSpan={5} className="text-secondary p-3">{presidentSearch.trim() ? "Nessun presidente corrisponde alla ricerca in questa regione." : "Nessun presidente in questa regione."}</td>
                            </tr>;
                            const associationLabel = getAssociationLabel(user);
                            const hospitalLabels = getHospitalLabels(user);
                            const associatedDoctors = managedRole === "CAS" ? doctors.filter((doctor) =>
                              doctor.presidentId === getPresidentId(user, users) && (doctor.casIds || []).includes(user.id),
                            ).sort((first, second) => `${first.lastName || ""} ${first.firstName || ""}`.localeCompare(`${second.lastName || ""} ${second.firstName || ""}`, "it-IT")) : [];
                            const casId = getCasId(user);
                            const depth =
                              user.role === "CAS" || (user.role === "GVP" && !casId)
                                ? "depth-1"
                                : "depth-2";
                            const requiresPresident =
                              user.role === "CAS" || user.role === "GVP";
                            const isUnassigned =
                              requiresPresident && !getPresidentId(user, users);
                            const casCount = users.filter(
                              (candidate) => candidate.role === "CAS" && getPresidentId(candidate, users) === user.id,
                            ).length;
                            const gvpCount = users.filter(
                              (candidate) => candidate.role === "GVP" && getPresidentId(candidate, users) === user.id,
                            ).length;
                            const canOpenUser = ["CAS", "GVP", "SM"].includes(managedRole) && canEditManagedUser(user);

                            if (managedRole === "GVP" && ["Presidente", "CAS"].includes(user.role)) {
                              return (
                                <tr className="table-light" key={user._rowKey || user.id}>
                                  <td className="fw-semibold" colSpan="5">
                                    CAS: <CasRoleBadge user={user} />{user.username}
                                  </td>
                                </tr>
                              );
                            }

                            if (manager?.role === "Admin") {
                              return (
                                <tr key={user.id} className="admin-president-row" role="button" tabIndex="0" onClick={() => openPresidentDetails(user)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openPresidentDetails(user); } }}>
                                  <td className="fw-medium" data-label="Presidente">{user.username} {user.disabled && <span className="badge text-bg-danger ms-2">Disattivato</span>}<small className="d-block d-md-none text-secondary admin-president-mobile-membership">{user.casMembership || "CAS non specificato"}</small></td>
                                  <td className="admin-president-membership" data-label="CAS di appartenenza">{user.casMembership || <span className="text-secondary">-</span>}</td>
                                  <td className="admin-president-count" data-label="CAS"><span className="badge text-bg-primary user-count-badge">{casCount}</span></td>
                                  <td className="admin-president-count" data-label="GVP"><span className="badge text-bg-info user-count-badge">{gvpCount}</span></td>
                                  <td className="text-end" data-label="Azioni"><div className="d-inline-flex gap-2"><button className={`btn btn-sm ${user.disabled ? "btn-outline-success" : "btn-outline-danger"}`} type="button" onClick={(event) => { event.stopPropagation(); togglePresidentActive(user); }}>{user.disabled ? "Attiva" : "Disattiva"}</button><button className="btn btn-outline-primary btn-sm" type="button" onClick={(event) => { event.stopPropagation(); handleEdit(user); }}>Modifica</button></div></td>
                                </tr>
                              );
                            }

                            return (
                              <tr
                                className={`${isUnassigned ? "user-row-unassigned" : ""} ${canOpenUser ? managedRole === "CAS" ? "cas-clickable-row" : "gvp-clickable-row" : ""}`}
                                key={user._rowKey || user.id}
                                role={canOpenUser ? "button" : undefined}
                                tabIndex={canOpenUser ? "0" : undefined}
                                onClick={canOpenUser ? () => handleEdit(user) : undefined}
                                onKeyDown={canOpenUser ? (event) => {
                                  if (event.key === "Enter" || event.key === " ") {
                                    event.preventDefault();
                                    handleEdit(user);
                                  }
                                } : undefined}
                              >
                                <td className="fw-medium user-name-column" data-label="Utente">
                                  {managedRole === "CAS" && <CasRoleBadge user={user} />}
                                  {requiresPresident && (
                                    <span
                                      className={`user-link-arrow ${depth} ${
                                        isUnassigned
                                          ? "is-unassigned"
                                          : "is-associated"
                                      }`}
                                      aria-hidden="true"
                                    >
                                      &rarr;
                                    </span>
                                  )}
                                  {user.username}
                                </td>
                                {managedRole === "SM" && <td data-label="Email" className="text-break">{user.email || "-"}</td>}
                                {!managedRole && <td data-label="Ruolo">
                                  <span className="badge text-bg-secondary">
                                    {roles.includes(user.role) ? roleLabel(user.role) : "Admin"}
                                  </span>
                                </td>}
                                {["CAS", "GVP", "SM"].includes(managedRole) && <>
                                  <td data-label="Telefono">{user.phone ? <a href={`tel:${user.phone}`} onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>{user.phone}</a> : "-"}</td>
                                </>}
                                {!["CAS", "SM"].includes(managedRole) && <td data-label="Associato a">
                                  {associationLabel ? (
                                    <span className="badge text-bg-success association-badge">
                                      {associationLabel}
                                    </span>
                                  ) : user.role === "GVP" && getPresidentId(user, users) ? (
                                    <span className="badge text-bg-light association-badge">
                                      Nessun CAS
                                    </span>
                                  ) : requiresPresident ? (
                                    <span className="badge text-bg-warning association-badge">
                                      Senza Presidente
                                    </span>
                                  ) : (
                                    <span className="text-secondary">-</span>
                                  )}
                                </td>}
                                {managedRole !== "SM" && <td data-label="Sede">
                                  {["Presidente", "CAS", "GVP"].includes(user.role) ? (
                                    hospitalLabels.length > 0 ? (
                                      <div className="d-flex flex-wrap gap-1">
                                        {hospitalLabels.map((label) => (
                                          <span className="badge text-bg-info association-badge" key={label}>
                                            {label}
                                          </span>
                                        ))}
                                      </div>
                                    ) : (
                                      <span className="text-secondary">
                                        Nessuna sede
                                      </span>
                                    )
                                  ) : (
                                    <span className="text-secondary">-</span>
                                  )}
                                </td>}
                                {managedRole === "CAS" && <td data-label="Medici assegnati">
                                  {associatedDoctors.length > 0 ? <div className="d-flex flex-column align-items-start gap-1">
                                    {associatedDoctors.map((doctor) => <span className="badge text-bg-secondary" key={doctor.id}>{doctor.lastName} {doctor.firstName}</span>)}
                                  </div> : <span className="text-secondary">Nessun medico assegnato</span>}
                                </td>}
                                {!managedRole && <td aria-label="Password impostata" data-label="Password">********</td>}
                                <td className="text-end" data-label="Azioni">
                                  {canEditManagedUser(user) && <button
                                    className="btn btn-outline-primary btn-sm"
                                    type="button"
                                    onClick={(event) => { event.stopPropagation(); handleEdit(user); }}
                                  >
                                    Modifica
                                  </button>
                                  }
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </div>
      </div>
      {changePresidentOpen && managedRole === "CAS" && isPresidentManager && <ChangePresidentDialog president={manager} users={users} onClose={() => setChangePresidentOpen(false)} />}
      {detailPresidentId && (() => {
        const president = users.find((user) => user.id === detailPresidentId && user.role === "Presidente");
        if (!president) return null;
        const linkedCas = users.filter((user) => user.role === "CAS" && getPresidentId(user, users) === getPresidentId(president, users));
        const linkedGvp = users.filter((user) => user.role === "GVP" && getPresidentId(user, users) === getPresidentId(president, users));
        const linkedUserRow = (user) => <li key={user.id}><span>{user.username}{user.disabled && <small className="d-block text-danger">Disattivato</small>}</span><button className={`btn btn-sm ${user.disabled ? "btn-outline-success" : "btn-outline-danger"}`} type="button" onClick={() => toggleManagedUserActive(user)}>{user.disabled ? "Attiva" : "Disattiva"}</button></li>;
        return <><button className="admin-president-detail-backdrop" type="button" aria-label="Chiudi dettagli Presidente" onClick={() => setDetailPresidentId(null)} /><div className="admin-president-detail-shell"><section className="card admin-president-detail" role="dialog" aria-modal="true" aria-labelledby="admin-president-detail-title"><div className="card-header d-flex align-items-center"><div><h2 className="card-title mb-0" id="admin-president-detail-title">{president.username}</h2>{president.casMembership && <small className="text-secondary">{president.casMembership}</small>}</div><button className="btn-close ms-auto" type="button" aria-label="Chiudi" onClick={() => setDetailPresidentId(null)} /></div><div className="card-body admin-president-detail-body"><section><h3>CAS <span className="badge text-bg-primary">{linkedCas.length}</span></h3>{linkedCas.length ? <ul>{linkedCas.map(linkedUserRow)}</ul> : <p className="text-secondary">Nessun CAS associato.</p>}</section><section><h3>GVP <span className="badge text-bg-info">{linkedGvp.length}</span></h3>{linkedGvp.length ? <ul>{linkedGvp.map(linkedUserRow)}</ul> : <p className="text-secondary">Nessun GVP associato.</p>}</section></div><div className="card-footer d-grid gap-2"><button className={`btn ${president.disabled ? "btn-outline-success" : "btn-outline-danger"}`} type="button" onClick={() => togglePresidentActive(president)}>{president.disabled ? "Attiva" : "Disattiva"}</button><button className="btn btn-primary" type="button" onClick={() => { setDetailPresidentId(null); handleEdit(president); }}>Modifica</button></div></section></div></>;
      })()}
    </>
  );
};
