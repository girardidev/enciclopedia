# Enciclopédia

Jogo de festa para jogar com os primos, cada um no seu celular. As perguntas saem das cartas; o app cuida das respostas, da votação e do placar.

## Pontos

- Escreveu a resposta certa: **3 pontos**, e fica fora da votação.
- Votou na resposta correta: **2 pontos**.
- Alguém votou na resposta que você inventou: **1 ponto** por voto.

O mínimo é de 3 jogadores e não há máximo. Respostas iguais viram uma opção só, e cada autor pontua. Ninguém vota na própria resposta.

## Publicar no GitHub Pages

O site é estático e não tem etapa de build. Em **Settings → Pages**, escolha **Deploy from a branch**, a branch `main` e a pasta `/ (root)`. No plano gratuito do GitHub, o repositório precisa ser público.

## Como a sala funciona

Não há servidor próprio nem cadastro. Os celulares conversam por três servidores MQTT públicos ao mesmo tempo (EMQX, HiveMQ e Mosquitto), então basta um deles funcionar. As mensagens são cifradas com uma chave derivada do código da sala. É proteção suficiente para um jogo, mas não escreva nada sigiloso.

Um dos celulares coordena a sala. Se ele sair ou perder a conexão, outro assume em cerca de 15 segundos. Quem recarrega a página volta para onde estava.

## Desenvolver

```sh
python3 -m http.server   # abra http://localhost:8000
npm test                 # testa as regras
```

- `js/game.js`: regras, sem rede nem tela
- `js/room.js`: sincronização da sala
- `js/app.js`: telas

Em localhost, `?broker=ws://localhost:9001` troca os servidores públicos por um local.
