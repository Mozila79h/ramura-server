# RAMURA TCG — servidor multiplayer (salas)

Este servidor fornece criação/entrada em salas de 2 jogadores e código de convite. Ele é a base de conexão; ainda não sincroniza as ações de uma partida nem executa as regras do duelo.

## Rodar localmente

1. Instale Node.js 18 ou superior.
2. Na pasta do servidor, execute `npm install`.
3. Execute `npm start`.
4. O servidor ficará disponível em `http://localhost:3000`.
5. No menu Multiplayer do HTML, informe esse endereço. Para amigos fora da sua rede, hospede este servidor em um serviço público com suporte a WebSocket e informe a URL HTTPS pública.

`ALLOWED_ORIGIN` pode ser definido com a origem do site para restringir CORS, por exemplo `https://seu-jogo.pages.dev`.

## Estado atual

- Salas com código aleatório.
- Limite de dois jogadores por sala.
- Validação básica do baralho com 12 cartas.
- Aviso de entrada, lotação e desconexão.
- As cartas são transmitidas como identificadores, não como dados secretos da coleção.

Próxima etapa: conectar o estado real da arena e validar no servidor cada ação de jogo. Não use este protótipo como servidor competitivo/seguro ainda.
