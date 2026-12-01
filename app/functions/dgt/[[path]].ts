// /dgt/* -> https://nap.dgt.es/* (incidencias DATEX II, refresco cada 3 min en el cliente)
import { makeProxy } from '../_lib/proxy';

export const onRequestGet = makeProxy({
  origin: 'https://nap.dgt.es',
  allow: ['datex2/v3/dgt/SituationPublication/datex2_v37.xml'],
  ttl: 90,
  type: 'application/xml; charset=utf-8',
});
