// Ref: a u32 handle to an entity that stays safe after the entity dies and its id is recycled.
//   packRef(gen, eid) = ((gen << 20) | eid) >>> 0   (the >>> 0 keeps bit 31 from going negative in JS comparisons)
// Gen lives in 1..4095 and a freed id bumps it with ((gen + 1) & 0xFFF) || 1, so a Ref is never 0 for a real entity
// and Ref === 0 is unambiguously "none". Up to 2^20 entity ids.
export const MAX_EID = 8192;
const EID_MASK = 0xfffff;

export const Gen = new Uint16Array(MAX_EID).fill(1);

export const packRef = (gen, eid) => ((gen << 20) | eid) >>> 0;
export const refEid = (r) => r & EID_MASK;
export const refGen = (r) => r >>> 20;

export const refOf = (eid) => packRef(Gen[eid], eid);
export const isLive = (r) => r !== 0 && refEid(r) < MAX_EID && Gen[refEid(r)] === refGen(r);
export const bumpGen = (eid) => {
    Gen[eid] = (Gen[eid] + 1) & 0xfff || 1;
};
