import {
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  type ChartOptions,
  Filler,
  Legend,
  LinearScale,
  LineElement,
  PointElement,
  RadialLinearScale,
  Tooltip,
} from "chart.js";

ChartJS.register(
  CategoryScale,
  LinearScale,
  BarElement,
  PointElement,
  LineElement,
  RadialLinearScale,
  Filler,
  Tooltip,
  Legend,
);

export const CHART_COLORS = {
  signal: "#c6ff4a",
  signalAlpha: "rgba(198, 255, 74, 0.22)",
  white: "#eff0e9",
  whiteAlpha: "rgba(239, 240, 233, 0.18)",
  amber: "#ffb84a",
  amberAlpha: "rgba(255, 184, 74, 0.22)",
  coral: "#ff6b6b",
  muted: "#aeb3a6",
  grid: "#262820",
  panel: "#141612",
};

const FONT_FAMILY = "OpenMono, ui-monospace, Consolas, monospace";

export const darkBarOptions: ChartOptions<"bar"> = {
  responsive: true,
  maintainAspectRatio: false,
  animation: { duration: 250 },
  plugins: {
    legend: {
      labels: {
        color: CHART_COLORS.muted,
        font: { family: FONT_FAMILY, size: 11 },
        boxWidth: 12,
      },
    },
    tooltip: {
      backgroundColor: CHART_COLORS.panel,
      titleColor: CHART_COLORS.signal,
      bodyColor: CHART_COLORS.white,
      borderColor: "#36392f",
      borderWidth: 1,
      titleFont: { family: FONT_FAMILY, size: 12 },
      bodyFont: { family: FONT_FAMILY, size: 11 },
    },
  },
  scales: {
    x: {
      ticks: { color: CHART_COLORS.muted, font: { family: FONT_FAMILY, size: 11 } },
      grid: { color: CHART_COLORS.grid },
    },
    y: {
      beginAtZero: true,
      ticks: { color: CHART_COLORS.muted, font: { family: FONT_FAMILY, size: 11 } },
      grid: { color: CHART_COLORS.grid },
    },
  },
};

export const darkLineOptions: ChartOptions<"line"> = {
  responsive: true,
  maintainAspectRatio: false,
  animation: { duration: 250 },
  interaction: {
    mode: "index",
    intersect: false,
  },
  plugins: {
    legend: {
      labels: {
        color: CHART_COLORS.muted,
        font: { family: FONT_FAMILY, size: 11 },
        boxWidth: 12,
      },
    },
    tooltip: {
      backgroundColor: CHART_COLORS.panel,
      titleColor: CHART_COLORS.signal,
      bodyColor: CHART_COLORS.white,
      borderColor: "#36392f",
      borderWidth: 1,
      titleFont: { family: FONT_FAMILY, size: 12 },
      bodyFont: { family: FONT_FAMILY, size: 11 },
    },
  },
  scales: {
    x: {
      ticks: { color: CHART_COLORS.muted, font: { family: FONT_FAMILY, size: 11 } },
      grid: { color: CHART_COLORS.grid },
    },
    y: {
      beginAtZero: true,
      ticks: { color: CHART_COLORS.muted, font: { family: FONT_FAMILY, size: 11 } },
      grid: { color: CHART_COLORS.grid },
    },
  },
};

export const darkRadarOptions: ChartOptions<"radar"> = {
  responsive: true,
  maintainAspectRatio: false,
  animation: { duration: 250 },
  plugins: {
    legend: {
      labels: {
        color: CHART_COLORS.muted,
        font: { family: FONT_FAMILY, size: 11 },
        boxWidth: 12,
      },
    },
    tooltip: {
      backgroundColor: CHART_COLORS.panel,
      titleColor: CHART_COLORS.signal,
      bodyColor: CHART_COLORS.white,
      borderColor: "#36392f",
      borderWidth: 1,
      titleFont: { family: FONT_FAMILY, size: 12 },
      bodyFont: { family: FONT_FAMILY, size: 11 },
    },
  },
  scales: {
    r: {
      min: 0,
      max: 100,
      ticks: {
        color: CHART_COLORS.muted,
        backdropColor: "transparent",
        font: { family: FONT_FAMILY, size: 10 },
        stepSize: 25,
      },
      grid: { color: CHART_COLORS.grid },
      angleLines: { color: CHART_COLORS.grid },
      pointLabels: {
        color: CHART_COLORS.white,
        font: { family: FONT_FAMILY, size: 11 },
      },
    },
  },
};
