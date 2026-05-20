const WORKPLACES = [
  { id: "vrchlabi", label: "Vrchlabí" },
  { id: "dvur", label: "Dvůr Králové nad Labem" },
  { id: "hradec", label: "Hradec Králové" },
  { id: "trutnov", label: "Trutnov" },
];

const WORKPLACE_IDS = WORKPLACES.map((w) => w.id);

const WORKPLACE_LABELS = {
  vse: "Vše (admin)",
  ...Object.fromEntries(WORKPLACES.map((w) => [w.id, w.label])),
};

module.exports = {
  WORKPLACES,
  WORKPLACE_IDS,
  WORKPLACE_LABELS,
};
