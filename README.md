# Radiooliveira2015 — site standalone

Site da web rádio do Alex, pronto para publicar no Railway e ligar no domínio
`radiooliveira2015.com.br`. Node.js puro, **zero dependências**.

## Rodar local

```bash
node server.js          # http://localhost:3000  (área do Alex em /area)
```

## Publicar no Railway

1. Subir esta pasta para um repositório no GitHub (ex.: `lexcine25/radiooliveira2015-site`).
2. No Railway: **New Project → Deploy from GitHub repo** e escolher o repositório.
3. Start command: `node server.js` (o Railway detecta pelo `package.json`).
4. Variáveis de ambiente:
   - `PORT` — o Railway define sozinho; não precisa criar.
   - `DATA_DIR=/data` — onde ficam os dados salvos (pedidos, recados, votos,
     contador, senha da área).
   - `AREA_CODIGO=<codigo secreto>` — código de segurança exigido para criar a
     senha da Área do Alex e para recuperar a senha. Sem ele, ninguém cria nem
     troca a senha (o e-mail de recuperação sozinho não basta).
5. Adicionar um **Volume** no serviço montado em `/data` (senão os dados somem
   a cada novo deploy).
6. Em **Settings → Networking → Custom Domain**, adicionar
   `radiooliveira2015.com.br` (e `www.radiooliveira2015.com.br`) e criar no
   painel do domínio os registros DNS que o Railway mostrar (CNAME). O HTTPS é
   automático.

## O que tem no site

- Player ao vivo próprio tocando o streaming da XCast
  (`https://stm9.xcast.com.br:9880/stream`, rádio 9880) com "tocando agora"
  vindo de `https://player.xcast.com.br/agora.php?porta=9880`.
- Banner com as 22 fotos do site atual passando sozinhas a cada 5 segundos.
- Locutor no ar, ouvinte do mês, Top 10, últimos vídeos, notícias.
- Peça sua música (salvo no servidor) + botão de WhatsApp.
- Enquete de estilo musical, mural de recados.
- Rodapé "Visitas: X | Online: Y" — contador começando em 16.525.980.
- **Área do Alex** em `/area` (link discreto no rodapé): senha de 6 números
  criada na primeira vez (guardada com hash; 5 erros travam 15 min), e-mail de
  recuperação `radiooliveira2014@gmail.com`. Lá ele troca textos, adiciona
  vídeos do YouTube por link, publica notícias, vê pedidos/recados, marca
  pedido como tocado, apaga itens, zera a enquete e troca senha/e-mail.
  O servidor **não envia e-mail**: a recuperação confirma o e-mail cadastrado
  na tela para criar uma senha nova.

## Dados

Tudo fica em `DATA_DIR/db.json` (padrão `./data`). Nenhuma senha em texto puro:
a senha da área é guardada com hash scrypt + salt. Para zerar a senha do Alex,
apague `admin.pinHash` e `admin.salt` do `db.json` (ele cria outra na próxima
visita a `/area`).
