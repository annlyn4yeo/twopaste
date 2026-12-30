// Pages can't host Durable Objects itself, so it hands the request to the Worker in src/.
export const onRequest = ({ request, env }) => env.API.fetch(request);
