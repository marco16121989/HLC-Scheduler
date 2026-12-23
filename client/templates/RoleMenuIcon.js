const ROLE_PATHS = {
  cas: [
    "M15 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
    "M7 21v-3a5 5 0 0 1 10 0v3",
    "M7 9a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z",
    "M2 20v-3a4 4 0 0 1 3-3.87",
    "M22 9a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z",
    "M22 20v-3a4 4 0 0 0-3-3.87",
  ],
  gvp: [
    "M11 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
    "M2 21v-2a6 6 0 0 1 12 0v2",
    "M20 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
    "M17 13a5 5 0 0 1 5 5v3",
  ],
  sm: [
    "M11 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
    "M2 21v-3a6 6 0 0 1 8-5.66",
    "M12 12h4l2 2h4v7H12Z",
  ],
};

export const RoleMenuIcon = ({ role }) => (
  <svg className="nav-icon admin-nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {ROLE_PATHS[role].map(path => <path d={path} key={path} />)}
  </svg>
);
