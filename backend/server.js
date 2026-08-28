const express=require("express");
const app=express();
app.use(express.json);
const PORT=4000;
app.post("/compile",async (req,res)=>{
    let code=req.body.code;
    let lang=req.body.lang;
    let input=req.body.input;
})