import { bootstrapGarage, readBootstrapConfig } from "./garageBootstrap";

bootstrapGarage(readBootstrapConfig(process.env)).catch((e) => {
  console.error(e);
  process.exit(1);
});
