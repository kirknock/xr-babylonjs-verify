/**
 * The platform's XR_* settings, read once from process.env for this process
 * (a worker): node-openxr 0.3.7 and later take them as parameters instead of
 * reading the environment themselves.
 */
import { xrEnv, xrEnvDebug } from "@kirknock/node-openxr-core/config/config.js";

export const envDebug = xrEnvDebug(process.env);
export const env = xrEnv(process.env, envDebug);
