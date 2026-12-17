"use strict";

const api = globalThis.messenger || globalThis.browser;
const option = document.getElementById("bridge");
const status = document.getElementById("status");
const send = data => api.runtime.sendMessage(data);

(async () => {
  const state = await send({op: "state"});
  if (!state || state.ok === false) throw new Error(state?.error || "Could not read bridge settings.");
  option.checked = state.enabled;
  option.disabled = false;
})().catch(error => { status.textContent = error.message; });

option.onchange = async () => {
  option.disabled = true;
  status.textContent = "";
  try {
    const result = await send({op: "bridge", enabled: option.checked});
    if (!result?.ok) throw new Error(result?.error || "Could not change bridge settings.");
  } catch (error) {
    option.checked = !option.checked;
    status.textContent = error.message;
  } finally {
    option.disabled = false;
  }
};
