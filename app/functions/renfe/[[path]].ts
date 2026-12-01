// /renfe/* -> https://gtfsrt.renfe.com/* (posiciones de trenes, refresco cada 15 s en el cliente)
import { makeProxy } from '../_lib/proxy';

export const onRequestGet = makeProxy({
  origin: 'https://gtfsrt.renfe.com',
  allow: ['vehicle_positions.json', 'vehicle_positions_LD.json'],
  ttl: 10,
  type: 'application/json; charset=utf-8',
});
